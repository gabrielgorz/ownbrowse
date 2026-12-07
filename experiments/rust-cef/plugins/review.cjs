const fs = require("node:fs");
const path = require("node:path");
const { TextDecoder } = require("node:util");
const P = require("../../../src/main/plugins.js");

const operations = new Map([
  ["message", "commands"],
  ["tabs.active", "tabs.read"],
  ["tabs.open", "tabs.control"],
  ["tabs.navigate", "tabs.control"],
]);

function snapshot(folder) {
  const origin = P.validOrigin(folder);
  if (origin?.kind !== "folder") throw new Error("Expected an absolute local plugin folder");
  const root = origin.pathStr;
  const content = new Map(), files = [];
  let bytes = 0, directories = 0;
  function walk(rel) {
    const dir = path.join(root, rel);
    if (fs.realpathSync(dir) !== dir) throw new Error("Symbolic link in plugin folder path");
    if (++directories > P.FILE_LIMIT) throw new Error("Plugin exceeds directory limit");
    const entries = fs.opendirSync(dir);
    try {
      for (let entry; (entry = entries.readSync());) {
        const name = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) throw new Error(`Symbolic link refused: ${name}`);
        if (!P.safeRelativePath(name, "")) throw new Error("Invalid plugin file path");
        if (entry.isDirectory()) { walk(name); continue; }
        if (!entry.isFile()) throw new Error(`Not a regular file: ${name}`);
        const abs = path.join(root, name);
        if (fs.realpathSync(abs) !== abs) throw new Error(`Symbolic link refused: ${name}`);
        const fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
          const stat = fs.fstatSync(fd);
          if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Not a regular file with exactly one link: ${name}`);
          if (!P.limitsOk({ n: files.length + 1, bytes: bytes + stat.size })) throw new Error("Plugin exceeds file or byte limit");
          const buf = Buffer.alloc(stat.size);
          let offset = 0;
          while (offset < buf.length) {
            const n = fs.readSync(fd, buf, offset, buf.length - offset, null);
            if (!n) throw new Error(`File changed during review: ${name}`);
            offset += n;
          }
          if (fs.readSync(fd, Buffer.alloc(1), 0, 1, null) || fs.fstatSync(fd).ctimeMs !== stat.ctimeMs)
            throw new Error(`File changed during review: ${name}`);
          bytes += buf.length;
          content.set(name, buf);
          files.push({ rel: name, sha256: P.hashFile(buf) });
        } finally { fs.closeSync(fd); }
      }
    } finally { entries.closeSync(); }
  }
  walk("");
  const manifestBytes = content.get("plugin.json");
  if (!manifestBytes) throw new Error("Missing plugin.json");
  const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
  const { manifest, warnings, error } = P.validateManifest(raw);
  if (error) throw new Error(error);
  if (manifest.permissions.some(p => !Object.hasOwn(P.PERMISSIONS, p))) throw new Error("Unknown permission");
  const assets = new Set([manifest.code, manifest.style, ...(manifest.panels ?? []).map(p => p.file)].filter(Boolean));
  for (const name of assets) if (!content.has(name)) throw new Error(`Missing declared asset: ${name}`);
  return { review: { manifest, warnings, files, bytes, hash: P.hashContent(files), level: P.highestLevel(manifest.permissions) }, assets, content };
}

function reviewLocal(folder) {
  return snapshot(folder).review;
}

// The caller supplies the approval from its trusted side, never from the plugin folder.
function acceptLocal(folder, approval) {
  const hash = approval?.hash;
  if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))
    throw new Error("Explicit approval hash required");
  const { review, assets, content } = snapshot(folder);
  if (review.hash !== hash) throw new Error("Plugin changed since review");
  const permissions = new Set(review.manifest.permissions);
  return {
    manifest: review.manifest,
    allows: operation => permissions.has(operations.get(operation)),
    readAsset: name => assets.has(name) ? Buffer.from(content.get(name)) : null,
  };
}

module.exports = { reviewLocal, acceptLocal };
