const fs = require("node:fs"), path = require("node:path");
const { randomUUID } = require("node:crypto");
const { cleanState, futureState } = require("./url.js");

function readSessionState(file, io = fs) {
  let raw;
  try { raw = io.readFileSync(file); } catch (e) {
    if (e.code === "ENOENT") return { state: null };
    throw e;
  }
  let parsed;
  try { parsed = JSON.parse(raw.toString("utf8")); } catch { /* preserve the undecodable snapshot below */ }
  const state = cleanState(parsed);
  if (state) return { state };
  const backup = file + (futureState(parsed) ? ".future-version-" : ".corrupt-") + randomUUID();
  io.writeFileSync(backup, raw, { flag: "wx", mode: 0o600, flush: true });
  return { state: null, backup };
}

function writeSessionState(file, state, io = fs) {
  io.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + randomUUID();
  try {
    io.writeFileSync(tmp, JSON.stringify(state, null, 2), { flag: "wx", mode: 0o600, flush: true });
    io.renameSync(tmp, file);
  } catch (e) {
    if (e.code !== "EEXIST") try { io.unlinkSync(tmp); } catch { /* cleanup only */ }
    throw e;
  }
}

module.exports = { readSessionState, writeSessionState };
