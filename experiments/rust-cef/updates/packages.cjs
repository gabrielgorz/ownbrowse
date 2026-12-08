const { createHash } = require("node:crypto");
const { isVersion, matchesFormat } = require("./rules.cjs");

const maxPackageBytes = 512 * 1024 * 1024;
const packages = [
  ["macos", "darwin", "arm64", "dmg"],
  ["windows", "win32", "x64", "exe"],
  ["linux", "linux", "x64", "deb"],
  ["linux", "linux", "x64", "AppImage"],
].map(([slug, platform, arch, type]) => {
  const file = `ownbrowse-rust-cef-experiment-${slug}-${arch}.${type}`;
  return { slug, platform, arch, type, file, manifestFile: `${file}.json` };
});

function buildManifest(version, { platform, arch, type, file }, bytes) {
  if (!isVersion(version) || bytes.length > maxPackageBytes || !matchesFormat(type, bytes)) {
    throw new Error(`Invalid update package: ${file}`);
  }
  return { version, platform, arch, type, file, size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex") };
}

module.exports = { packages, maxPackageBytes, buildManifest };
