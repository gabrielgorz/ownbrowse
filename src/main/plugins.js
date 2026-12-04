// Plugins: PURE rules (manifest, permissions, paths, origin, hash, diff, lock), tested with `npm test`.
// Everything that comes from a plugin is UNTRUSTED data: validated here before any file is copied or code is run.
const { tr } = require("./i18n.js");
const path = require("node:path");
const crypto = require("node:crypto");

const API_PLUGIN = 0;   // plugin contract (manifest and plugin.*); bump it when it changes in an incompatible way
const FILE_LIMIT = 200, BYTE_LIMIT = 5 * 1024 * 1024;
const LEVELS = ["low", "medium", "high", "critical"];

// Single source of the permissions (the validator, the review screen, the guide and the JSON Schema read from here).
const PERMISSIONS = {
  commands: { level: "low", text: "add commands to the command bar and run isolated code (no network, no files) when you use them" },
  "tabs.read": { level: "medium", text: "read the title and address of the tab you are using" },
  "tabs.control": { level: "medium", text: "open pages in new tabs and take the current tab to another address" },
  panels: { level: "medium", text: "open pages from the plugin itself in isolated tabs (no network and no access to the browser); their text can imitate parts of a site" },
  "interface.style": { level: "high", text: "change the look of ALL the browser's interface, including hiding or disguising notices and buttons (like a site's permission request)" },
};

const ID = /^[a-z0-9][a-z0-9-]{1,39}$/, ID_CMD = /^[a-z0-9][a-z0-9-]{0,39}$/, VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const noControlChars = s => !/[\u0000-\u001f\u007f]/.test(s);
const text = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max && noControlChars(v) ? v.trim() : null;

// Relative, portable path inside the plugin folder: no "..", no leading slash, no backslash, only simple characters.
function safeRelativePath(rel, ext) {
  if (typeof rel !== "string" || !rel || rel.length > 100 || rel.startsWith("/") || rel.includes("\\") || !rel.endsWith(ext)) return null;
  const parts = rel.split("/");
  if (parts.some(p => !/^[A-Za-z0-9._-]+$/.test(p) || p === "." || p === ".." || p.startsWith(".git"))) return null;
  return parts.join("/");
}
// Defense in depth: even a "safe" path only counts if, once resolved, it stays INSIDE the base.
function resolveInside(base, rel) {
  const b = path.resolve(base), p = path.resolve(b, rel);
  return p === b || p.startsWith(b + path.sep) ? p : null;
}

// Validates and CLEANS the manifest: returns { manifest, warnings } or { error }. Unknown fields are discarded.
function validateManifest(m) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return { error: tr("plugin.json must be an object") };
  if (m.api !== API_PLUGIN) return { error: tr("\"api\" must be {0} (this browser only understands that one)", API_PLUGIN) };
  if (typeof m.id !== "string" || !ID.test(m.id)) return { error: tr('"id" must have 2 to 40 lowercase letters, digits or hyphens') };
  const name = text(m.name, 60); if (!name) return { error: tr('"name" is required (up to 60 characters)') };
  if (typeof m.version !== "string" || !VERSION.test(m.version) || m.version.length > 40) return { error: tr('"version" must look like 1.0.0') };
  const out = { api: API_PLUGIN, id: m.id, name, version: m.version };
  for (const [k, max] of [["descricao", 300], ["author", 80], ["license", 40]]) {
    if (m[k] === undefined) continue;
    const v = text(m[k], max); if (!v) return { error: tr("\"{0}\" must be a text of up to {1} characters", k, max) };
    out[k] = v;
  }
  if (!Array.isArray(m.permissions) || m.permissions.length > 10) return { error: tr('"permissions" must be a list (it may be empty)') };
  for (const p of m.permissions) if (typeof p !== "string" || !(p in PERMISSIONS)) return { error: tr("unknown permission: {0} (use: {1})", JSON.stringify(p), Object.keys(PERMISSIONS).join(", ")) };
  out.permissions = [...new Set(m.permissions)];
  if (m.style !== undefined) { const e = safeRelativePath(m.style, ".css"); if (!e) return { error: tr('"style" must be a simple path ending in .css, inside the plugin') }; out.style = e; }
  if (m.code !== undefined) { const c = safeRelativePath(m.code, ".js"); if (!c) return { error: tr('"code" must be a simple path ending in .js, inside the plugin') }; out.code = c; }
  if (m.panels !== undefined) {
    if (!Array.isArray(m.panels) || m.panels.length > 5) return { error: tr('"panels" must be a list of up to 5') };
    const ids = new Set(); out.panels = [];
    for (const p of m.panels) {
      const t = p && text(p.title, 60), filePath = p && safeRelativePath(p.file, ".html");
      if (!p || typeof p.id !== "string" || !ID_CMD.test(p.id) || !t || ids.has(p.id) || !filePath) return { error: tr('each panel needs a unique "id", "title" and "file" (a simple .html, inside the plugin)') };
      ids.add(p.id); out.panels.push({ id: p.id, title: t, file: filePath });
    }
  }
  if (m.commands !== undefined) {
    if (!Array.isArray(m.commands) || m.commands.length > 20) return { error: tr('"commands" must be a list of up to 20') };
    const ids = new Set(); out.commands = [];
    for (const c of m.commands) {
      const t = c && text(c.title, 60);
      if (!c || typeof c.id !== "string" || !ID_CMD.test(c.id) || !t || ids.has(c.id)) return { error: tr('each command needs a unique "id" (lowercase letters, digits, hyphens) and "title"') };
      ids.add(c.id); out.commands.push({ id: c.id, title: t });
    }
  }
  // coherence: what the plugin uses must be declared (otherwise the API would refuse later, in a confusing way)
  if (out.style && !out.permissions.includes("interface.style")) return { error: tr('using "style" requires the "interface.style" permission') };
  if ((out.code || out.commands?.length) && !out.permissions.includes("commands")) return { error: tr('using "code" or "commands" requires the "commands" permission') };
  if (out.panels?.length && !out.permissions.includes("panels")) return { error: tr('using "panels" requires the "panels" permission') };
  if (out.commands?.length && !out.code) return { error: tr('"commands" requires "code" (the .js file that runs them)') };
  if (out.code && !out.commands?.length) return { error: tr('"code" without "commands": the code only runs when a command is used') };
  const warnings = [];
  if (!out.license) warnings.push(tr('does not declare "license"'));
  if (!out.author) warnings.push(tr('does not declare "author"'));
  for (const p of out.permissions) {
    const uses = p === "interface.style" ? !!out.style : p === "commands" ? !!out.code : p === "panels" ? !!out.panels?.length : true;   // tabs.* can only be known from the code (we do not read the JS here)
    if (!uses) warnings.push(tr("asks for \"{0}\" but does not declare what uses it", p));
  }
  return { manifest: out, warnings };
}

// Where to install from: only a local folder or a git https address. No ssh, git://, ext:: nor an argument disguised as a URL.
function validOrigin(input, { allowFile = false } = {}) {
  if (typeof input !== "string") return null;
  const local = path.isAbsolute(input) ? input : input.trim();
  if (local.length <= 500 && !/[\u0000-\u001f]/.test(local) && path.isAbsolute(local))
    return { kind: "folder", pathStr: path.resolve(local) };
  const t = input.trim();
  if (!t || t.length > 500 || /[\s\u0000-\u001f]/.test(t) || t.startsWith("-")) return null;
  let u; try { u = new URL(t); } catch { return null; }
  if (u.protocol === "https:" && u.hostname && !u.username && !u.password) return { kind: "git", url: u.href };
  if (allowFile && u.protocol === "file:") return { kind: "git", url: u.href };   // test only
  return null;
}

const hashFile = buf => crypto.createHash("sha256").update(buf).digest("hex");
// Fingerprint of the whole content: changes if ANY file changes, disappears, appears or is renamed.
function hashContent(inputs) {
  const h = crypto.createHash("sha256");
  for (const e of [...inputs].sort((a, b) => a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)) h.update(`${e.rel}\0${e.sha256}\n`);
  return h.digest("hex");
}
const limitsOk = ({ n, bytes }) => n <= FILE_LIMIT && bytes <= BYTE_LIMIT;

// What changed between what the person approved and what is being offered (an update or an edited file).
function diffPlugin(before, after) {
  const a = before.files, b = after.files;
  const added = [...b.keys()].filter(k => !a.has(k)).sort(), removedList = [...a.keys()].filter(k => !b.has(k)).sort();
  const changed = [...b.keys()].filter(k => a.has(k) && a.get(k) !== b.get(k)).sort();
  const pa = new Set(before.manifest.permissions), pb = new Set(after.manifest.permissions);
  return { added, removedList, changed, newPermissions: [...pb].filter(p => !pa.has(p)), removedPermissions: [...pa].filter(p => !pb.has(p)),
    version: { from: before.manifest.version, to: after.manifest.version } };
}
const highestLevel = perms => perms.reduce((m, p) => Math.max(m, LEVELS.indexOf(PERMISSIONS[p]?.level)), -1) < 0 ? "none" : LEVELS[perms.reduce((m, p) => Math.max(m, LEVELS.indexOf(PERMISSIONS[p]?.level)), -1)];

// plugins.lock.json: what the person APPROVED (permissions and hash). It may have been edited/corrupted: cleans everything.
const LOCK_VERSION = 1;
function cleanLock(d) {
  const plugins = {};
  if (!d || typeof d !== "object" || (d.version !== undefined && d.version !== LOCK_VERSION) || typeof d.plugins !== "object" || d.plugins === null) return { version: LOCK_VERSION, plugins };
  for (const [id, p] of Object.entries(d.plugins).slice(0, 200)) {
    if (!ID.test(id) || !p || typeof p !== "object" || !/^[0-9a-f]{64}$/.test(p.hash || "")) continue;
    plugins[id] = { origin: typeof p.origin === "string" ? p.origin.slice(0, 500) : "", commit: /^[0-9a-f]{40}$/.test(p.commit || "") ? p.commit : null,
      version: typeof p.version === "string" && VERSION.test(p.version) ? p.version : "0.0.0", approvedPermissions: (Array.isArray(p.approvedPermissions) ? p.approvedPermissions : []).filter(x => x in PERMISSIONS),
      hash: p.hash, enabled: p.enabled !== false, installedAt: Number.isFinite(p.installedAt) ? p.installedAt : 0,
      files: Object.fromEntries(Object.entries(p.files && typeof p.files === "object" ? p.files : {}).slice(0, FILE_LIMIT).filter(([rel, h]) => typeof rel === "string" && rel.length <= 200 && /^[0-9a-f]{64}$/.test(h))) };
  }
  return { version: LOCK_VERSION, plugins };
}
module.exports = { API_PLUGIN, PERMISSIONS, LEVELS, FILE_LIMIT, BYTE_LIMIT, LOCK_VERSION, safeRelativePath, resolveInside, validateManifest, validOrigin,
  hashFile, hashContent, limitsOk, diffPlugin, highestLevel, cleanLock };
