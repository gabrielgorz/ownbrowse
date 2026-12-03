const fs = require("node:fs");
const path = require("node:path");
const { USER_LAYER, IGNORED } = require("./agent.js");
const { LOGO_FILES, ICON_FILE } = require("./branding.js");

function resetCustomizations(config, data, defaults, required) {
  config = fs.realpathSync(config);
  data = fs.realpathSync(data);
  const managed = [...USER_LAYER, ...LOGO_FILES, ICON_FILE];
  if (managed.some(name => data === path.join(config, name) || data.startsWith(path.join(config, name) + path.sep))) {
    throw new Error("The data folder overlaps the customization layer");
  }
  const stat = name => fs.lstatSync(path.join(config, name), { throwIfNoEntry: false });
  const entries = name => fs.readdirSync(path.join(config, name));
  function checkTree(name, info) {
    if (info?.isFile()) return;
    if (!info?.isDirectory()) throw new Error("The customization layer contains a non-regular entry");
    for (const entry of entries(name)) {
      if (IGNORED.includes(entry)) throw new Error("The customization directory contains unmanaged entries");
      const child = path.join(name, entry);
      checkTree(child, stat(child));
    }
  }
  const moves = [];
  for (const name of managed) {
    const info = stat(name);
    if (!info) continue;
    if (["interface", "plugins", "my-plugins"].includes(name) ? !info.isDirectory() : !info.isFile()) {
      throw new Error("The customization layer contains a non-regular entry");
    }
    // Keep plugins/.removed and its parent in place, even when there are active plugins.
    for (const entry of name === "plugins" ? entries(name).filter(e => !IGNORED.includes(e)).map(e => path.join(name, e)) : [name]) {
      checkTree(entry, entry === name ? info : stat(entry));
      moves.push(entry);
    }
  }
  let updatePreference;
  if (moves.includes("settings.json")) {
    const fd = fs.openSync(path.join(config, "settings.json"), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) throw new Error("Settings must be a regular file");
      const text = fs.readFileSync(fd, "utf8");
      try { updatePreference = JSON.parse(text)?.check_updates; } catch { /* invalid settings have no saved preference */ }
    } finally { fs.closeSync(fd); }
  }
  const backup = fs.mkdtempSync(config + ".reset-");
  const staged = path.join(backup, "defaults");
  const moved = [], installed = [];
  try {
    fs.mkdirSync(staged);
    for (const name of required) fs.copyFileSync(path.join(defaults, name), path.join(staged, name));
    if (typeof updatePreference === "boolean") {
      const stagedSettings = path.join(staged, "settings.json");
      const settings = JSON.parse(fs.readFileSync(stagedSettings, "utf8"));
      if (settings.check_updates !== updatePreference) {
        settings.check_updates = updatePreference;
        fs.writeFileSync(stagedSettings, JSON.stringify(settings, null, 2) + "\n");
      }
    }
    if (moves.some(name => path.dirname(name) === "plugins")) fs.mkdirSync(path.join(backup, "plugins"));
    for (const name of moves) {
      fs.renameSync(path.join(config, name), path.join(backup, name));
      moved.push(name);
    }
    for (const name of required) {
      fs.linkSync(path.join(staged, name), path.join(config, name)); // never overwrite a concurrent edit
      installed.push(name);
    }
  } catch (error) {
    for (const name of installed) {
      try {
        const live = path.join(config, name), a = fs.lstatSync(live), b = fs.lstatSync(path.join(staged, name));
        if (a.dev === b.dev && a.ino === b.ino) fs.unlinkSync(live);
      } catch { /* leave the original in the backup if the live path cannot be cleared */ }
    }
    for (const name of moved.reverse()) {
      try {
        const live = path.join(config, name);
        if (!fs.lstatSync(live, { throwIfNoEntry: false })) fs.renameSync(path.join(backup, name), live);
      } catch { /* an original that cannot be put back remains in the backup */ }
    }
    error.backup = backup;
    throw error;
  } finally {
    try { fs.rmSync(staged, { recursive: true, force: true }); } catch { /* defaults only, no originals */ }
  }
  return backup;
}

module.exports = { resetCustomizations };
