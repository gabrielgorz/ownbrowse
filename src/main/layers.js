const { tr } = require("./i18n.js");
// Layers: what belongs to the program (changes on every update) and what belongs to the user (NEVER touched by an update). Pure rules, tested with `npm test`.
// The user's: settings.json, keys.json, style.css, interface/ (interface clone), my-instructions.md, plugins/ (future). The program's: the app, defaults/ and the generated guide.
const API_INTERFACE = 2;   // bump it when the window.nav contract (preload.js) or the structure a user's interface must follow changes

// Settings missing from the user's file get the DEFAULT in memory, without rewriting the file: a new version with a new field does not silently change behavior.
const settingsDefaults = fields => Object.fromEntries(Object.entries(fields).map(([k, c]) => [k, c.defaultValue]));
const withDefaults = (fields, user) => ({ ...settingsDefaults(fields), ...user });

// Shortcuts the program ships that the user does not have (they may have removed one on purpose, so we only LIST them, never put them back).
function missingShortcuts(defaultValue, user) {
  const used = new Set(Object.values(user || {}));
  return Object.entries(defaultValue || {}).filter(([, action]) => !used.has(action)).map(([keyName, action]) => ({ keyName, action }));
}

// Which interface to load: the user's (clone) only if it is complete and made for this API. Otherwise the default one, WITHOUT deleting or touching the clone.
function chooseInterface({ hasDir, hasIndex, manifest, currentApi = API_INTERFACE }) {
  if (!hasDir) return { use: "default" };
  if (!hasIndex) return { use: "default", notice: tr("interface/ exists but has no index.html: using the default interface (your folder was not touched)") };
  if (!manifest || !Number.isInteger(manifest.api)) return { use: "default", notice: tr("interface/interface.json missing or without \"api\": using the default interface (your folder was not touched)") };
  if (manifest.api !== currentApi) return { use: "default", notice: tr("your interface is for API {0} and this version uses {1}: using the default interface. Your folder was kept; compare it with reference/interface/ and update it", manifest.api, currentApi) };
  return { use: "user" };
}

// The interface (cloned or not) has NO network at all: only local files and data:. Site icons arrive ready from the main process (favicon.js).
// This closes the leak channel (a plugin's CSS could request an image to count which sites you open).
function interfaceRequest(url) {
  return /^(file|data|devtools|blob):/.test(url);
}
module.exports = { API_INTERFACE, settingsDefaults, withDefaults, missingShortcuts, chooseInterface, interfaceRequest };
