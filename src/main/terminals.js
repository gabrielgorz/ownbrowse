// Terminal profiles: PURE rules (validate proposals, compare with the approved one, build the command without a shell), tested with `npm test`.
// A "proposal" comes from terminals.json, which the AI agent can write: it is UNTRUSTED data. It only becomes a terminal after the person approves
// the exact command, and the approval is sealed outside the folder the agent writes to (terminalhost.js).
const { tr } = require("./i18n.js");
const path = require("node:path");
const crypto = require("node:crypto");
const { canonical } = require("./seals.js");

const MAX_PROFILES = 20, MAX_OPEN = 8, MAX_ARGS = 40;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// The command is a PROGRAM (name or path), never a shell line: no quotes, semicolons, pipes, redirections, expansions.
const FORBIDDEN_IN_COMMAND = /["'`;&|$<>()*?!{}\[\]#\\]/;

function validateProposal(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return { error: tr("each terminal must be an object") };
  const name = typeof p.name === "string" ? p.name.trim() : "";
  if (!name || name.length > 40 || CONTROL_CHARS.test(name)) return { error: tr('"name" must have 1 to 40 characters, no control characters') };
  const command = typeof p.command === "string" ? p.command.trim() : "";
  if (!command || command.length > 300 || CONTROL_CHARS.test(command)) return { error: tr("\"command\" of «{0}» must be a text of up to 300 characters", name) };
  if (FORBIDDEN_IN_COMMAND.test(command.replace(/^[A-Za-z]:\\/, "C:/").replace(/\\/g, "/"))) return { error: tr("\"command\" of «{0}» is a program, not a shell line: no quotes, ; & | $ < > ( ) * ? ! { } [ ] #", name) };
  const args = p.args === undefined ? [] : p.args;
  if (!Array.isArray(args) || args.length > MAX_ARGS || args.some(a => typeof a !== "string" || a.length > 500 || CONTROL_CHARS.test(a))) return { error: tr("\"args\" of «{0}» must be a list of up to {1} texts (each up to 500 characters, no control characters)", name, MAX_ARGS) };
  const cwd = p.cwd === undefined ? "~" : p.cwd;
  if (typeof cwd !== "string" || !cwd || cwd.length > 300 || CONTROL_CHARS.test(cwd) || !(cwd === "~" || cwd.startsWith("~/") || cwd.startsWith("~\\") || path.isAbsolute(cwd) || /^[A-Za-z]:[\\/]/.test(cwd))) return { error: tr("\"cwd\" of «{0}» must be ~, ~/folder or a full path", name) };
  return { profile: { name, command, args: [...args], cwd } };
}
// Reads terminals.json (a list, or { terminals: [...] }): returns the valid ones and the reason for each refused one. Nothing here runs anything.
function cleanProposals(json) {
  const list = Array.isArray(json) ? json : (json && Array.isArray(json.terminals) ? json.terminals : null);
  if (!list) return { valid: [], refused: json === undefined || json === null ? [] : [{ reason: tr("terminals.json must be a list of terminals") }] };
  const valid = [], refused = [], names = new Set();
  for (const p of list.slice(0, MAX_PROFILES * 2)) {
    const r = validateProposal(p);
    if (r.error) { refused.push({ name: typeof p?.name === "string" ? p.name.slice(0, 40) : undefined, reason: r.error }); continue; }
    if (names.has(r.profile.name.toLowerCase())) { refused.push({ name: r.profile.name, reason: tr("repeated name") }); continue; }
    if (valid.length >= MAX_PROFILES) { refused.push({ name: r.profile.name, reason: tr("more than {0} terminals", MAX_PROFILES) }); continue; }
    names.add(r.profile.name.toLowerCase()); valid.push(r.profile);
  }
  return { valid, refused };
}

// The identity of what was approved: what will be EXECUTED (resolved command, arguments, folder). Changing any one is another profile.
const idOf = ({ command, args, cwd }) => crypto.createHash("sha256").update(canonical({ command, args, cwd })).digest("hex").slice(0, 16);
// Compares a proposal with what the person already approved: "approved" | "changed" (same name, other command: must approve again) | "new".
function proposalState(approvedList, proposal) {
  const same = approvedList.find(a => a.proposed && a.proposed.command === proposal.command && canonical(a.proposed.args) === canonical(proposal.args) && a.proposed.cwd === proposal.cwd && a.name === proposal.name);
  if (same) return { state: "approved", profile: same };
  return approvedList.some(a => a.name.toLowerCase() === proposal.name.toLowerCase()) ? { state: "changed" } : { state: "new" };
}
function expandCwd(cwd, home) {
  if (cwd === "~") return home;
  if (cwd.startsWith("~/") || cwd.startsWith("~\\")) return path.join(home, cwd.slice(2));
  return cwd;
}
function resolveWindowsProgram(name, { arch, env, exists, fullPathOnly }) {
  const win = path.win32;
  const absolute = value => /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(value);
  if (absolute(name)) return /\.(exe|com)$/i.test(name) && exists(name) ? name : null;
  if (fullPathOnly || win.basename(name) !== name || name.includes(":")) return null;
  const exe = /\.exe$/i.test(name) ? name : name + ".exe";
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] || "";
  for (const entry of pathValue.split(";")) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!absolute(dir)) continue;
    const candidate = win.join(dir, exe);
    if (exists(candidate)) return candidate;
    // The npm shim is not executable by the PTY. Use the binary from its platform package directly.
    if (name.toLowerCase() !== "copilot" || !exists(win.join(dir, "copilot.cmd"))) continue;
    const binary = win.join("@github", `copilot-win32-${arch}`, "copilot.exe");
    const nested = win.join(dir, "node_modules", "@github", "copilot", "node_modules", binary);
    const hoisted = win.join(dir, "node_modules", binary);
    if (exists(nested)) return nested;
    if (exists(hoisted)) return hoisted;
  }
  return null;
}
// How the program is started. WITHOUT interpreting the command in a shell: the program and the arguments become argv ("$0" "$@"), never shell text.
// On macOS/Linux uses the interactive LOGIN shell only to inherit the person's PATH (nvm, global npm): an app opened from Finder does not have it.
function howToStart({ platform, shell, program, args, isShell }) {
  if (platform === "win32") return { file: program, args };
  if (isShell) return { file: program, args: ["-l", ...args] };
  return { file: shell, args: ["-l", "-i", "-c", 'exec "$0" "$@"', program, ...args] };
}
function systemShell({ platform, env, exists }) {
  if (platform === "win32") return env.ComSpec || "cmd.exe";
  if (env.SHELL && path.isAbsolute(env.SHELL) && exists(env.SHELL)) return env.SHELL;
  return platform === "darwin" ? "/bin/zsh" : "/bin/bash";
}
// The app's own suggestions (they do not depend on terminals.json): they still need approval.
const builtins = ({ shell, hasClaude, hasCopilot }) => [{ name: "System shell", command: shell, args: [], cwd: "~", isShell: true }, ...(hasClaude ? [{ name: "Claude Code", command: "claude", args: [], cwd: "~" }] : []), ...(hasCopilot ? [{ name: "GitHub Copilot CLI", command: "copilot", args: [], cwd: "~" }] : [])];
module.exports = { MAX_PROFILES, MAX_OPEN, validateProposal, cleanProposals, idOf, proposalState, expandCwd, resolveWindowsProgram, howToStart, systemShell, builtins };
