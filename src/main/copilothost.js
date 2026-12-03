const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { TextDecoder } = require("node:util");
const { tr } = require("./i18n.js");
const { validateRequest } = require("./agent.js");
const { FILES, LIMIT, proposal } = require("./copilot.js");

module.exports = function createCopilot(config, respond, busy) {
  let pending = null, last = null, running = false;
  const error = text => ({ ok: false, error: tr(text) });
  function read(filename) {
    const entry = fs.lstatSync(filename);
    if (!entry.isFile() || entry.nlink !== 1 || entry.size > LIMIT) throw new Error();
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > LIMIT || entry.ino !== stat.ino || entry.dev !== stat.dev) throw new Error();
      const bytes = Buffer.alloc(LIMIT + 1);
      let size = 0, count;
      while (size < bytes.length && (count = fs.readSync(fd, bytes, size, bytes.length - size)) > 0) size += count;
      const end = fs.fstatSync(fd);
      if (size > LIMIT || end.mtimeMs !== stat.mtimeMs || end.ctimeMs !== stat.ctimeMs || end.size !== size) throw new Error();
      return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size)), stat };
    } finally { fs.closeSync(fd); }
  }
  function replace(change, original, next) {
    const dest = path.join(config, change.file), tmp = path.join(config, `.copilot-${randomUUID()}`);
    const old = read(dest);
    if (old.text !== original) return false;
    let staged = false;
    try {
      fs.writeFileSync(tmp, next, { flag: "wx", mode: old.stat.mode & 0o777 }); staged = true;
      const current = read(dest);
      if (current.text !== original || current.stat.ino !== old.stat.ino || current.stat.dev !== old.stat.dev) return false;
      fs.renameSync(tmp, dest);
      staged = false;
      return true;
    } finally { if (staged) fs.rmSync(tmp, { force: true }); }
  }
  async function ask(text) {
    const request = validateRequest(text);
    if (request.error) return { ok: false, error: request.error };
    if (pending || running || busy()) return error("Another customization request is already open.");
    const entry = pending = { id: randomUUID() };
    running = true;
    try {
      const originals = Object.fromEntries(FILES.map(file => [file, read(path.join(config, file)).text]));
      const raw = await respond(request.request);
      if (pending !== entry) return { ok: false };
      if (raw?.error) { pending = null; return error(raw.error); }
      const change = proposal(raw, originals);
      if (!change) { pending = null; return error("The customization proposal was invalid."); }
      entry.change = change;
      return { ok: true, id: entry.id, file: change.file, review: change.review };
    } catch {
      if (pending !== entry) return { ok: false };
      pending = null;
      return error("Could not prepare the customization preview.");
    } finally { running = false; }
  }
  function decide(id, accept) {
    if (!pending?.change || id !== pending.id) return error("This customization preview is no longer open.");
    const entry = pending; pending = null;
    if (!accept) return { ok: true };
    if (busy()) return error("Another customization request is already open.");
    try {
      if (!replace(entry.change, entry.change.before, entry.change.after)) return error("The file changed after review. No changes were applied.");
      last = entry;
      return { ok: true, id };
    } catch { return error("Could not write the customization file."); }
  }
  function undo(id) {
    if (!last || last.id !== id || pending || busy()) return error("This customization cannot be undone now.");
    try {
      if (!replace(last.change, last.change.after, last.change.before)) return error("The file was edited after applying. Undo left it untouched.");
      last = null;
      return { ok: true };
    } catch { return error("Could not write the customization file."); }
  }
  return { ask, decide, undo, cancel() { if (pending && !pending.change) pending = null; } };
};
