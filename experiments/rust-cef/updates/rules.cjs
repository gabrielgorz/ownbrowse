const { createHash } = require("node:crypto");

const versionPattern = /^(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}(?![\s\S])/;
const isVersion = value => typeof value === "string" && versionPattern.test(value);

function isNewer(candidate, current) {
  if (!isVersion(candidate) || !isVersion(current)) return false;
  const a = candidate.split(".").map(Number), b = current.split(".").map(Number);
  const difference = a.findIndex((part, i) => part !== b[i]);
  return difference !== -1 && a[difference] > b[difference];
}

function packageFile({platform, arch, type}, version, channel) {
  if (!isVersion(version)) return null;
  const target = {darwin:["arm64","macos"],win32:["x64","windows"],linux:["x64","linux"]}[platform];
  if (!target || arch !== target[0]) return null;
  if (channel === "experimental") return `ownbrowse-rust-cef-experiment-${target[1]}-${arch}.${type}`;
  if (channel !== "stable") return null;
  const suffix = {darwin:{dmg:"mac-arm64.dmg"},win32:{exe:"win-x64.exe"},
    linux:{deb:"linux-amd64.deb",AppImage:"linux-x86_64.AppImage"}}[platform][type];
  return typeof suffix === "string" ? `Ownbrowse-${version}-${suffix}` : null;
}

function selectUpdate(input) {
  const { release, manifest, target, current } = input ?? {};
  const { platform, arch } = target ?? {};
  const { version, type, file, size, sha256 } = manifest ?? {};
  if (!manifest || Object.keys(manifest).length !== 7 ||
      !["version", "platform", "arch", "type", "file", "size", "sha256"].every(key => Object.hasOwn(manifest, key)) ||
      manifest.platform !== platform || manifest.arch !== arch || !isNewer(version, current)) return null;

  const channel = input.channel ?? "experimental";
  let types;
  if (platform === "darwin" && arch === "arm64") types = ["zip", "dmg"];
  else if (platform === "win32" && arch === "x64") types = ["zip", "exe"];
  else if (platform === "linux" && arch === "x64") types = ["zip", "deb", "AppImage"];
  else return null;

  if (!types.includes(type) || typeof file !== "string" || file !== packageFile({platform,arch,type},version,channel) ||
      !Number.isSafeInteger(size) || size <= 0 ||
      typeof sha256 !== "string" || sha256.length !== 64 || /[^0-9a-f]/.test(sha256)) return null;

  if (release?.tag_name !== (channel === "stable" ? `v${version}` : `experimental-rust-cef-${version}`) || release.draft !== false ||
      release.prerelease !== false || !Array.isArray(release.assets)) return null;
  const matches = release.assets.filter(asset => asset?.name === file);
  if (matches.length !== 1 || matches[0].size !== size) return null;
  return { version, platform, arch, type, file, size, sha256 };
}

// shortcut: lightweight format markers only, validate package contents if an installer is added.
function matchesFormat(type, bytes) {
  switch (type) {
    case "zip": return bytes.length >= 22 &&
      [0x04034b50, 0x06054b50].includes(bytes.readUInt32LE(0));
    case "exe": {
      if (bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) return false;
      const pe = bytes.readUInt32LE(60);
      if (pe < 64 || pe > bytes.length - 26 || bytes.readUInt32LE(pe) !== 0x4550) return false;
      const machine = bytes.readUInt16LE(pe + 4);
      const magic = bytes.readUInt16LE(pe + 24);
      if (!((machine === 0x014c && magic === 0x10b) || (machine === 0x8664 && magic === 0x20b))) return false;
      const count = bytes.readUInt16LE(pe + 6);
      const optional = bytes.readUInt16LE(pe + 20);
      const table = pe + 24 + optional;
      if (!count || optional < 64 || table + 40 * count > bytes.length) return false;
      let overlay = table + 40 * count;
      for (let section = table; section < table + 40 * count; section += 40) {
        const size = bytes.readUInt32LE(section + 16);
        const start = bytes.readUInt32LE(section + 20);
        if (size) overlay = Math.max(overlay, start + size);
      }
      // NSIS stores its firstheader after the PE stub, not inside a section.
      return overlay <= bytes.length - 28 && bytes.readUInt32LE(overlay + 4) === 0xdeadbeef &&
        bytes.toString("latin1", overlay + 8, overlay + 20) === "NullsoftInst" &&
        bytes.readUInt32LE(overlay + 20) > 0 &&
        bytes.readUInt32LE(overlay + 24) > 28 &&
        bytes.readUInt32LE(overlay + 24) <= bytes.length - overlay;
    }
    case "dmg": return bytes.length >= 512 && bytes.toString("latin1", bytes.length - 512, bytes.length - 508) === "koly";
    case "deb": return bytes.subarray(0, 22).equals(Buffer.from("!<arch>\ndebian-binary "));
    case "AppImage": return bytes.length >= 64 && bytes.readUInt32BE(0) === 0x7f454c46 &&
      bytes[4] === 2 && bytes[5] === 1 && bytes.readUInt16LE(18) === 62 &&
      bytes.toString("latin1", 8, 11) === "AI\x02";
    default: return false;
  }
}

function verifyCandidate(input) {
  const update = selectUpdate(input);
  const bytes = input?.bytes;
  return !!update && Buffer.isBuffer(bytes) && bytes.length === update.size &&
    matchesFormat(update.type, bytes) && createHash("sha256").update(bytes).digest("hex") === update.sha256;
}

module.exports = { packageFile, isVersion, isNewer, matchesFormat, selectUpdate, verifyCandidate };
