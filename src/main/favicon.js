// Site icons: the main process fetches them and hands them ready (data:) to the interface, which has no network access at all.
// Pure functions, tested with `npm test`. The content comes from a site (untrusted data): type and size are limited.
const crypto = require("node:crypto");
const LIMIT = 100 * 1024;   // bytes
const MIMES = new Set(["image/png", "image/x-icon", "image/vnd.microsoft.icon", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]);   // SVG in <img> does not run scripts
const isValidMime = ct => { const m = String(ct || "").split(";")[0].trim().toLowerCase(); return MIMES.has(m) ? m : null; };
const toDataUrl = (mime, bytes) => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
const key = url => crypto.createHash("sha1").update(String(url)).digest("hex");
// Only an image data: URL of reasonable size will do for the interface (it reads from the disk cache, which may have been altered).
const isDataUrlOk = d => typeof d === "string" && /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(d) && d.length <= LIMIT * 1.4 + 64;
const siteOrigin = url => {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.origin : ""; }
  catch { return ""; }
};
module.exports = { siteOrigin, LIMIT, isValidMime, toDataUrl, key, isDataUrlOk };
