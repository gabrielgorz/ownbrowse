// The provider returns a small edit, never a file body, path, command or URL.
const { validateKeys, validateSettings } = require("./url.js");
const FILES = ["style.css", "settings.json", "keys.json"];
const LIMIT = 32 * 1024;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const colors = ["--accent", "--background", "--text", "--palette-surface", "--page-bg"];
const settings = ["theme", "tab_layout", "favorites_view", "show_logo"];

function proposal(raw, originals) {
  if (typeof raw !== "string" || Buffer.byteLength(raw) > 4096) return null;
  try {
    const data = JSON.parse(raw);
    if (!object(data) || Object.keys(data).length !== 2 || !FILES.includes(data.file) || !object(data.edit)) return null;
    const { file, edit } = data, entries = Object.entries(edit), before = originals[file];
    if (!entries.length || entries.length > 8 || typeof before !== "string") return null;
    let after, review;
    if (file === "style.css") {
      if (!entries.every(([k, v]) => colors.includes(k) && typeof v === "string" && /^#[a-f\d]{6}$/i.test(v))) return null;
      review = `:root { ${entries.map(([k, v]) => `${k}: ${v};`).join(" ")} }\n`;
      after = before + "\n" + review;
    } else {
      const current = JSON.parse(before);
      if (!object(current)) return null;
      if (file === "settings.json" ? !entries.every(([k]) => settings.includes(k)) : validateKeys(edit)) return null;
      const next = { ...current, ...edit };
      if ((file === "settings.json" ? validateSettings(next) : validateKeys(next))) return null;
      const changed = entries.filter(([key, value]) => current[key] !== value);
      if (!changed.length) return null;
      review = changed.flatMap(([key, value]) => [
        ...(Object.hasOwn(current, key) ? [`- ${JSON.stringify(key)}: ${JSON.stringify(current[key])}`] : []),
        `+ ${JSON.stringify(key)}: ${JSON.stringify(value)}`,
      ]).join("\n");
      after = JSON.stringify(next, null, 2) + "\n";
    }
    return Buffer.byteLength(after) <= LIMIT ? { file, before, after, review } : null;
  } catch { return null; }
}
module.exports = { FILES, LIMIT, proposal };
