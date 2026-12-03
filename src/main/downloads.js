// Downloads: pure functions (tested with `npm test`). The file name comes from the SITE, so it is untrusted data:
// it can never leave the downloads folder nor contain a character the system refuses.
const path = require("node:path");

function safeName(raw) {
  let n = path.basename(String(raw || "").replace(/\\/g, "/"));            // "../../x" and "C:\\x" become just "x"
  n = n.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").replace(/^[. ]+/, "").replace(/[. ]+$/, "");   // control characters are forbidden on Windows; no dot/space at the ends
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = "_" + n;         // Windows reserved names
  if (n.length > 150) { const ext = path.extname(n).slice(0, 20); n = n.slice(0, 150 - ext.length) + ext; }
  return n || "download";
}
// If it already exists, appends " (1)", " (2)"... before the extension.
function unique(dir, name, exists) {
  if (!exists(path.join(dir, name))) return name;
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) { const c = `${base} (${i})${ext}`; if (!exists(path.join(dir, c))) return c; }
  return `${base} (${Date.now()})${ext}`;
}
// Programs and scripts are never launched from the downloads page: they can only be shown in the folder.
const runnable = name => /\.(app|exe|msi|bat|cmd|com|scr|lnk|sh|command|ps1|vbs|jar|dmg|pkg|desktop)$/i.test(name);
module.exports = { safeName, unique, runnable };
