const { tr } = require("./i18n.js");
// Notes: PURE rules (safe names, title, cleaning, search), tested with `npm test`.
// Each note is a simple .md file in userData/notes/ (private: outside the configuration folder the AI agent edits).
const MAX_TEXT = 20000, MAX_NOTES = 1000;
const NAME = /^\d{8}-\d{6}(-[a-z0-9]{1,40}(-[a-z0-9]{1,40})*)?\.md$/;      // only names the browser itself generates: no path, no ".."

const isValidName = n => typeof n === "string" && n.length <= 120 && NAME.test(n);
const pad = n => String(n).padStart(2, "0");
const slug = t => String(t).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
// Name: date-time + a piece of the start of the text; if it already exists, the caller passes `exists` and gets -2, -3...
function fileName(text, now, exists = () => false) {
  const d = new Date(now), base = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`, s = slug(text);
  for (let i = 1; i < 1000; i++) { const n = `${base}${s ? "-" + s : ""}${i > 1 ? "-" + i : ""}.md`; if (!exists(n)) return n; }
  throw new Error(tr("too many notes in the same second"));
}
// Text coming from the screen or from disk is data: no control characters (except \n and \t), size limit.
function cleanText(t) { return typeof t === "string" ? t.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, MAX_TEXT).trim() : ""; }
const titleOf = t => { const l = cleanText(t).split("\n").map(x => x.replace(/^#+\s*/, "").trim()).find(Boolean) || tr("(no text)"); return l.slice(0, 80); };
// Note body: the text and, if it came from a page, the address (http(s) only) and its title at the end.
function buildNote(text, page) {
  const t = cleanText(text); if (!t) return "";
  const url = page && typeof page.url === "string" && /^https?:\/\//i.test(page.url) ? page.url.slice(0, 500) : "";
  return url ? tr("{0}\n\n---\nPage: {1}\n{2}", t, cleanText(page.title || "").replace(/\n/g, " ").slice(0, 200) || url, url) : t;
}
const search = (notes, q) => { const s = String(q || "").toLowerCase().trim(); return s ? notes.filter(n => `${n.title}\n${n.text}`.toLowerCase().includes(s)) : notes; };
module.exports = { MAX_TEXT, MAX_NOTES, isValidName, fileName, cleanText, titleOf, buildNote, search, slug };
