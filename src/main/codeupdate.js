// Code-only updates, pure rules (tested with `npm test`): manifest and checksum rules, a small tar reader for hostile input, and which code the boot loader runs.
// Nothing here touches the disk or the network. The boot loader (src/boot.js) and codeupdatehost.js do that.
const zlib = require("node:zlib");
const { parseVersion, isNewer } = require("./updates.js");

const MAX_PACK = 30 * 1024 * 1024, MAX_FILES = 2000, MAX_TOTAL = 60 * 1024 * 1024, MAX_ATTEMPTS = 2;
const TOP = ["src", "defaults", "assets", "locales", "examples", "package.json", "node_modules"];   // the only top-level names a pack may hold
const REQUIRED = ["package.json", "src/main/main.js", "src/shell/index.html", "src/terminal/terminal.html"];
const SHA_RE = /^[0-9a-f]{64}$/;
const packName = v => `ownbrowse-code-${v}.tar.gz`;

// code-manifest.json -> the cleaned manifest, or null. `file` must be the name we derive from the version (never a path).
function readManifest(m) {
  if (!m || typeof m !== "object" || !parseVersion(m.version) || parseVersion(m.version).pre) return null;
  if (typeof m.electron !== "string" || !/^\d+\.\d+\.\d+$/.test(m.electron) || m.file !== packName(m.version) || !SHA_RE.test(m.sha256)) return null;
  if (!Number.isInteger(m.size) || m.size <= 0 || m.size > MAX_PACK) return null;
  return { version: m.version, electron: m.electron, file: m.file, sha256: m.sha256, size: m.size };
}
// SHA256SUMS.txt ("<hash>  <file>" per line, `*` marks binary mode) -> { file: hash }
function parseSums(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) { const m = line.match(/^([0-9a-fA-F]{64}) [ *]([^\s/\\]+)$/); if (m) out[m[2]] = m[1].toLowerCase(); }
  return out;
}

// ---- tar: gunzip with a cap (a gzip bomb stops at MAX_TOTAL + headers), then a ustar reader that refuses anything but plain files and folders
function gunzip(buf) { return zlib.gunzipSync(buf, { maxOutputLength: MAX_TOTAL + MAX_FILES * 1024 + 4096 }); }
const text = (b, o, n) => { const s = b.subarray(o, o + n), z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString("utf8"); };
function octal(b, o, n) { const s = text(b, o, n).trim(); if (!/^[0-7]+$/.test(s)) throw new Error("bad tar number"); return parseInt(s, 8); }
function safeName(name) {
  if (!name || name.includes("\\") || name.includes("\0") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new Error(`unsafe path: ${name}`);
  const parts = name.replace(/\/$/, "").split("/");
  if (parts.some(p => p === "" || p === "." || p === "..")) throw new Error(`unsafe path: ${name}`);
  if (!TOP.includes(parts[0])) throw new Error(`path outside the allowed folders: ${name}`);
  if (parts[0] === "node_modules" && parts[1] !== "@xterm") throw new Error(`path outside the allowed folders: ${name}`);
  if (parts[0] === "package.json" && parts.length > 1) throw new Error(`unsafe path: ${name}`);
  return parts.join("/");
}
// tar bytes -> [{ name, data }] (files only; folders are created from the file paths). Throws on anything hostile.
function readTar(tar) {
  const files = []; let total = 0, o = 0;
  while (o + 512 <= tar.length) {
    const h = tar.subarray(o, o + 512); if (h.every(x => x === 0)) break;
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (sum !== octal(h, 148, 8)) throw new Error("bad tar header checksum");
    const type = String.fromCharCode(h[156] || 48), size = octal(h, 124, 12), prefix = text(h, 345, 155), name = (prefix ? prefix + "/" : "") + text(h, 0, 100);
    if (type !== "0" && type !== "5") throw new Error(`entry type not allowed: ${name}`);   // symlinks, hardlinks, devices, pax/GNU extensions
    const clean = safeName(name); o += 512;
    if (type === "5") continue;
    if (o + size > tar.length) throw new Error("tar is cut short");
    if (files.length >= MAX_FILES) throw new Error("too many files");
    if ((total += size) > MAX_TOTAL) throw new Error("pack is too big once unpacked");
    files.push({ name: clean, data: tar.subarray(o, o + size) }); o += Math.ceil(size / 512) * 512;
  }
  return files;
}

// ---- which code to run. current = { version, previous, badVersions } (current.json), bootState = { version, attempts } (boot-state.json).
// inspect(version) -> { ok, electron } looks at the folder (cheap structure check). Returns what to run and what to write back; it never throws.
const clean = c => ({ version: parseVersion(c?.version) ? c.version : null, previous: parseVersion(c?.previous) ? c.previous : null, badVersions: Array.isArray(c?.badVersions) ? c.badVersions.filter(v => parseVersion(v)) : [] });
// `version` is bad: remember it, step back to the previous one (or to the bundled code)
function rollback(current, version) {
  const c = clean(current), bad = c.badVersions.includes(version) ? c.badVersions : [...c.badVersions, version];
  return c.version === version ? { version: c.previous, previous: null, badVersions: bad } : { ...c, badVersions: bad };
}
function chooseCode({ bundledVersion, electron, current, bootState, inspect }) {
  let c = clean(current);
  for (let i = 0; i < 3 && c.version; i++) {
    const v = c.version, info = inspect(v);
    if (!isNewer(v, bundledVersion)) { c = { version: null, previous: null, badVersions: c.badVersions }; break; }   // a full installer caught up: the update is obsolete
    const tried = bootState?.version === v ? Number(bootState.attempts) || 0 : 0;
    if (c.badVersions.includes(v) || !info?.ok || info.electron !== electron || tried >= MAX_ATTEMPTS) { c = rollback(c, v); continue; }
    return { version: v, current: c, bootState: { version: v, attempts: tried + 1 }, keep: keep(c) };
  }
  return { version: null, current: c, bootState: null, keep: keep(c) };
}
// Version folders of userData/code to keep (the rest, and any `.tmp` leftovers, are deleted by the boot loader).
const keep = c => [c.version, c.previous].filter(Boolean);

module.exports = { MAX_PACK, MAX_FILES, MAX_TOTAL, MAX_ATTEMPTS, TOP, REQUIRED, packName, readManifest, parseSums, gunzip, readTar, rollback, chooseCode, keep, clean };
