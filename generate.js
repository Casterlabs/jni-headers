const fs = require("fs");
const path = require("path");
const tar = require("tar");
const AdmZip = require("adm-zip");

const TMP_DIR = path.join(__dirname, "tmp");

const VERSIONS = [8, 11, 17, 21, 25];
const ARCHITECTURES = [
  "x64",
  "x86",
  "x32",
  "ppc64",
  "ppc64le",
  "s390x",
  "aarch64",
  "arm",
  "sparcv9",
  "riscv64",
];
const OSES = ["linux", "windows", "mac", "solaris", "aix"];

const KEEP = new Set([
  "LICENSE",
  "NOTICE",
  "THIRD_PARTY_README",
  "ASSEMBLY_EXCEPTION",
  "release",
  "legal",

  "include",
]);

async function downloadAndExtract(version, arch, os, downloadLink) {
  const tmpDir = path.join(TMP_DIR, `${version}-${arch}-${os}`);
  const mergeDir = path.join(__dirname, "versions", String(version));
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(mergeDir, { recursive: true });

  const fileName = path.basename(new URL(downloadLink).pathname);
  const destPath = path.join(tmpDir, fileName);

  console.log(`Downloading ${version} ${arch} ${os} -> ${fileName}`);

  const response = await fetch(downloadLink);
  if (!response.ok) {
    throw new Error(`Failed to download ${downloadLink}: ${response.status}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(destPath, buffer);

  // Extract the archive, stripping the top-level directory
  if (fileName.endsWith(".tar.gz")) {
    await tar.x({ file: destPath, cwd: tmpDir, strip: 1 });
  } else if (fileName.endsWith(".zip")) {
    const zip = new AdmZip(destPath);
    for (const entry of zip.getEntries()) {
      // Strip the first path component
      const parts = entry.entryName.split("/");
      if (parts.length <= 1) continue;
      const stripped = parts.slice(1).join("/");
      if (!stripped) continue;

      const destFile = path.join(tmpDir, stripped);
      if (entry.isDirectory) {
        fs.mkdirSync(destFile, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(destFile), { recursive: true });
        fs.writeFileSync(destFile, entry.getData());
      }
    }
  } else {
    throw new Error(`Unknown archive format: ${fileName}`);
  }

  // Remove the archive after extraction
  fs.unlinkSync(destPath);

  // On macOS, the JDK is inside Contents/Home
  const contentsHome = path.join(tmpDir, "Contents", "Home");
  const extractDir = fs.existsSync(contentsHome) ? contentsHome : tmpDir;

  // Merge the include folder (and other kept files) into the version directory
  for (const entry of fs.readdirSync(extractDir)) {
    if (!KEEP.has(entry)) continue;

    const src = path.join(extractDir, entry);
    const dest = path.join(mergeDir, entry);

    if (fs.statSync(src).isDirectory()) {
      copyDirMerge(src, dest);
    } else if (!fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
    }
  }

  // Clean up tmp directory
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log(`  Merged into ${path.relative(__dirname, mergeDir)}`);
  return mergeDir;
}

// Recursively copy src into dest, merging directories and skipping existing files
function copyDirMerge(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src)) {
    const srcPath = path.join(src, entry);
    const destPath = path.join(dest, entry);
    if (fs.statSync(srcPath).isDirectory()) {
      copyDirMerge(srcPath, destPath);
    } else if (!fs.existsSync(destPath)) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

async function checkDownload(version, arch, os) {
  // console.log(`Generating version for ${version} ${arch} on ${os}`);

  // https://api.adoptium.net/q/swagger-ui/#/Assets/getLatestAssets
  const url = `https://api.adoptium.net/v3/assets/latest/${version}/hotspot?architecture=${arch}&image_type=jdk&os=${os}&vendor=eclipse`;
  const response = await fetch(url);
  const data = await response.json();

  if (!data.length) {
    // console.log(`  No results, skipping.`);
    return null;
  }

  const downloadLink = data[0].binary.package.link;
  // console.log(`  Download: ${downloadLink}`);

  return {
    version,
    arch,
    os,
    downloadLink,
  };
}

async function main() {
  const versionsDir = path.join(__dirname, "versions");

  // Clean up existing versions directory
  if (fs.existsSync(versionsDir)) {
    fs.rmSync(versionsDir, { recursive: true });
  }

  const downloadPromises = [];
  for (const version of VERSIONS) {
    for (const arch of ARCHITECTURES) {
      for (const os of OSES) {
        downloadPromises.push(checkDownload(version, arch, os));
      }
    }
  }

  const downloads = (await Promise.all(downloadPromises)).filter(
    (d) => d !== null,
  );

  // De-duplicate: per version+os, only keep the first architecture found
  // (headers are the same across architectures for a given OS)
  const seen = new Set();
  const uniqueDownloads = downloads.filter((d) => {
    const key = `${d.version}-${d.os}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  for (const download of uniqueDownloads) {
    console.log(
      `Found download for version ${download.version} on ${download.os}`,
    );

    await downloadAndExtract(
      download.version,
      download.arch,
      download.os,
      download.downloadLink,
    );
  }

  // Write a timestamp file
  fs.writeFileSync(
    path.join(versionsDir, "GENERATED_AT"),
    new Date().toISOString(),
  );
}

function cleanup() {
  if (fs.existsSync(TMP_DIR)) {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }
}

process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(1));
process.on("SIGTERM", () => process.exit(1));

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
