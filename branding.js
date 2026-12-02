// Logo and app icon the person can swap: a file in the config folder. Pure rules (which bytes are acceptable), tested with `npm test`.
// logo.svg | logo.png -> shown in the sidebar (handed to the interface as a data: URL: the interface has no file access nor network).
// icon.png            -> the Dock / window icon. Anything else is ignored and the default one stays.
const LOGO_FILES = ["logo.svg", "logo.png"], ICON_FILE = "icon.png", MAX_LOGO = 512 * 1024, MAX_ICON = 2 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isPng = (buf, max) => Buffer.isBuffer(buf) && buf.length > 24 && buf.length <= max && buf.subarray(0, 8).equals(PNG_MAGIC);
// An SVG only ever runs as an <img> (no scripts there), but we still want plain, small, real SVG text: no DTD/entities, no scripts, no external references.
function isSvg(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 20 || buf.length > MAX_LOGO) return false;
  const t = buf.toString("utf8");
  return /^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(t) && !/<!(DOCTYPE|ENTITY)|<script|<foreignObject|\bon\w+\s*=|(?:href|src)\s*=\s*["'](?!#|data:image\/)/i.test(t);
}
// name: "logo.svg" | "logo.png"; returns a data: URL or "" when the file is not acceptable.
function logoDataUrl(name, buf) {
  if (name === "logo.png") return isPng(buf, MAX_LOGO) ? "data:image/png;base64," + buf.toString("base64") : "";
  if (name === "logo.svg") return isSvg(buf) ? "data:image/svg+xml;base64," + buf.toString("base64") : "";
  return "";
}
module.exports = { LOGO_FILES, ICON_FILE, MAX_LOGO, MAX_ICON, isPng, isSvg, logoDataUrl };
