// Asking the AI agent for a change via the "+": PURE rules (request, prompt, command, diff, user layer), tested with `npm test`.
// The agent is an external program (today: Claude Code). Nothing here runs anything: it only builds what will be run and checks the result.
const { tr } = require("./i18n.js");
const path = require("node:path");

// What the agent may touch, and what the before/after snapshot covers: the PERSON's layer. Never the lock, nor the generated files.
const USER_LAYER = ["settings.json", "keys.json", "style.css", "my-instructions.md", "terminals.json", "boosts.json", "interface", "plugins", "my-plugins"];
const IGNORED = [".removed"];   // folder of removed/old plugins: not in the snapshot (it would only grow)
const MAX_REQUEST = 2000;

// The text the person typed: 1 to 2000 characters, no control characters (except line breaks).
function validateRequest(t) {
  if (typeof t !== "string") return { error: tr("the request must be a text") };
  const s = t.replace(/\r\n/g, "\n").trim();
  if (!s) return { error: tr("type what you want to change") };
  if (s.length > MAX_REQUEST) return { error: tr("the request is over {0} characters", MAX_REQUEST) };
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(s)) return { error: tr("the request has invalid characters") };
  return { request: s };
}

// What the agent receives. The request goes inside triple quotes and is the person's DATA; the rules come from us.
function buildPrompt(request) {
  return tr("You are tweaking the browser \"Ownbrowse\" at the request of the person who uses it. This folder is their configuration.\nRead AGENTS.md (in this folder) BEFORE acting: it says everything that can be changed and how.\n\nThe person's request:\n\"\"\"\n{0}\n\"\"\"\n\nRules:\n- Edit ONLY files in this folder. Use the smallest level that solves it: first style.css, settings.json and keys.json; then a plugin; last of all the cloned interface.\n- New plugins: write them in my-plugins/<id>/ (never in plugins/). Do NOT try to install and **never say you installed**: say you created the plugin in my-plugins/<id>/ and that the person needs to install it (the browser shows the \"Review and install…\" button and, with the approval lock off, which is the default, installs directly). You do not know which mode is active, and the lock is not yours to change.\n- Never edit plugins.lock.json, AGENTS.md, CLAUDE.md, schema/ nor reference/.\n- If the request needs something the browser does not offer (see the limits in AGENTS.md), say so clearly instead of improvising.\n- Finish with 2 to 4 lines: what changed and where. Answer in the same language the request was written in.", request);
}

// The Claude Code command, WITHOUT a shell and with the minimum: only read and edit files (no Bash), automatic editing only inside this folder,
// no saved session and no loading of the person's global settings. The prompt goes through standard input (never as an argument).
function argvClaude() {
  return ["-p", "--tools", "Read,Edit,Write,Glob,Grep", "--permission-mode", "acceptEdits", "--no-session-persistence", "--setting-sources", "project", "--disable-slash-commands"];
}
// What the person sees in the approval: exactly what will be run.
const visibleCommand = pathStr => tr("{0} {1}", pathStr, argvClaude().join(" "));

// Result of comparing the before and after snapshots: { rel: sha256 }.
function diffSnapshots(before, after) {
  const a = Object.keys(before), d = new Set(Object.keys(after));
  return { added: Object.keys(after).filter(k => !(k in before)).sort(), removedList: a.filter(k => !d.has(k)).sort(), changed: a.filter(k => d.has(k) && before[k] !== after[k]).sort() };
}
const onChanged = df => df.added.length + df.removedList.length + df.changed.length > 0;
// New plugins the agent left in my-plugins/<id>/ (only those that did not exist before).
function newPlugins(diff) {
  const ids = new Set();
  for (const rel of diff.added) { const m = rel.match(/^my-plugins\/([a-z0-9][a-z0-9-]{1,39})\//); if (m) ids.add(m[1]); }
  return [...ids].sort();
}
// Relative path always with "/" and inside the folder (for the snapshot and the undo).
function safeRel(base, abs) { const r = path.relative(base, abs); return r && !r.startsWith("..") && !path.isAbsolute(r) ? r.split(path.sep).join("/") : null; }
module.exports = { USER_LAYER, IGNORED, MAX_REQUEST, validateRequest, buildPrompt, argvClaude, visibleCommand, diffSnapshots, onChanged, newPlugins, safeRel };
