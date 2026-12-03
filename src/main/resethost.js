const fs = require("node:fs");
const path = require("node:path");
const { USER_LAYER } = require("./agent.js");
const { LOGO_FILES, ICON_FILE } = require("./branding.js");

function resetCustomizations(config, data, defaults, required) {
  config = fs.realpathSync(config);
  data = fs.realpathSync(data);
  const managed = [...USER_LAYER, ...LOGO_FILES, ICON_FILE];
  if (managed.some(name => data === path.join(config, name) || data.startsWith(path.join(config, name) + path.sep))) {
    throw new Error("The data folder overlaps the customization layer");
  }
  const backup = fs.mkdtempSync(config + ".reset-");
  const staged = path.join(backup, "defaults");
  const moved = [], installed = [];
  try {
    fs.mkdirSync(staged);
    for (const name of required) fs.copyFileSync(path.join(defaults, name), path.join(staged, name));
    const liveSettings = path.join(config, "settings.json");
    let updatePreference;
    if (fs.lstatSync(liveSettings, { throwIfNoEntry: false })?.isFile()) {
      const text = fs.readFileSync(liveSettings, "utf8");
      try { updatePreference = JSON.parse(text)?.check_updates; } catch { /* invalid settings have no saved preference */ }
    }
    if (typeof updatePreference === "boolean") {
      const stagedSettings = path.join(staged, "settings.json");
      const settings = JSON.parse(fs.readFileSync(stagedSettings, "utf8"));
      if (settings.check_updates !== updatePreference) {
        settings.check_updates = updatePreference;
        fs.writeFileSync(stagedSettings, JSON.stringify(settings, null, 2) + "\n");
      }
    }
    for (const name of managed) {
      try { fs.renameSync(path.join(config, name), path.join(backup, name)); }
      catch (e) { if (e.code === "ENOENT") continue; throw e; }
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
