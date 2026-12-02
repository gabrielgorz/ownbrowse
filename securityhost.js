// The PERSON's security settings (the gear): by default, plugins, boosts and proposed terminals take effect without an approval screen;
// whoever wants the lock turns on "Require my approval". It lives in userData and is SEALED (HMAC, key outside the agent's folder): the AI agent cannot turn off the lock of someone who turned it on.
// Missing file = default (automatic). File present but tampered with or unreadable = lock ON (the safe side).
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const S = require("./seals.js");

module.exports = function createSecurity({ DATA_DIR, key }) {
  const FILE = path.join(DATA_DIR, "security.json"), body = askFor => ({ version: 1, requireApproval: askFor });
  function askFor() {
    let txt; try { txt = fs.readFileSync(FILE, "utf8"); } catch (e) { return e.code === "ENOENT" ? false : true; }
    try { const r = JSON.parse(txt); return typeof r.requireApproval === "boolean" && S.verify(key(), body(r.requireApproval), r.sealValue) ? r.requireApproval : true; } catch { return true; }
  }
  function set(value) {
    if (typeof value !== "boolean") throw new Error(tr("invalid value"));
    const k = key(); if (!S.keyOk(k)) throw new Error(tr("no seal key"));
    fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE + ".tmp", JSON.stringify({ ...body(value), sealValue: S.seal(k, body(value)) }, null, 2)); fs.renameSync(FILE + ".tmp", FILE);
  }
  ipcMain.handle("security-read", () => ({ requireApproval: askFor() }));
  ipcMain.handle("security-save", (_e, value) => { try { set(value); return { ok: true, requireApproval: askFor() }; } catch (e) { return { ok: false, error: e.message }; } });
  return { askFor, set, FILE };
};
