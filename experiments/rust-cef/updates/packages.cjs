const { createHash } = require("node:crypto");
const { isVersion, matchesFormat, packageFile } = require("./rules.cjs");

const maxPackageBytes = 512 * 1024 * 1024;
const targets = [
  ["macos", "darwin", "arm64", "dmg"],
  ["windows", "win32", "x64", "exe"],
  ["linux", "linux", "x64", "deb"],
  ["linux", "linux", "x64", "AppImage"],
];
function packagesFor(version, channel) {
  return targets.map(([slug, platform, arch, type]) => {
    const file = packageFile({platform,arch,type}, version, channel);
    if (!file) throw Error("Invalid package version or channel");
    const manifestFile = channel === "stable" ? `ownbrowse-cef-${platform}-${arch}-${type}.json` : `${file}.json`;
    return { slug, platform, arch, type, file, manifestFile };
  });
}
const packages = packagesFor("0.0.0","experimental");

function buildManifest(version, { platform, arch, type, file }, bytes) {
  if (!isVersion(version) || bytes.length > maxPackageBytes || !matchesFormat(type, bytes)) {
    throw new Error(`Invalid update package: ${file}`);
  }
  return { version, platform, arch, type, file, size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex") };
}

module.exports = { packagesFor, packages, maxPackageBytes, buildManifest };
