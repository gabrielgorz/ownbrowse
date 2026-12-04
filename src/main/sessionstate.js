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
  try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw)); } catch { /* preserve the undecodable snapshot below */ }
  const state = cleanState(parsed);
  if (state) return { state };
  const backup = file + (futureState(parsed) ? ".future-version-" : ".corrupt-") + randomUUID();
  writeAtomically(backup, raw, io);
  return { state: null, backup };
}

function writeSessionState(file, state, io = fs) {
  io.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomically(file, JSON.stringify(state, null, 2), io);
}

function writeAtomically(file, data, io) {
  const tmp = path.join(path.dirname(file), ".session-state.tmp-" + randomUUID());
  let staged = false;
  try {
    io.writeFileSync(tmp, data, { flag: "wx", mode: 0o600, flush: true });
    staged = true;
    io.renameSync(tmp, file);
  } catch (e) {
    if (staged || e.code !== "EEXIST") try { io.unlinkSync(tmp); } catch { /* cleanup only */ }
    throw e;
  }
}

module.exports = { readSessionState, writeSessionState };
