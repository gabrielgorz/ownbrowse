const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const A = require("./agent.js");
const TM = require("./terminals.js");
const { tr } = require("./i18n.js");

function isExecutable(filePath) { try { const st = fs.statSync(filePath); return st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0); } catch { return false; } }
function findAgent(pref, TEST_MODE) {
  if (TEST_MODE) {
    if (pref === "copilot") return process.env.OWNBROWSE_FAKE_COPILOT ? { agent: "copilot", pathStr: process.env.OWNBROWSE_FAKE_COPILOT } : null;
    return process.env.OWNBROWSE_FAKE_AGENT ? { agent: "fake", pathStr: process.env.OWNBROWSE_FAKE_AGENT } : null;
  }
  const ids = A.AGENT_IDS.includes(pref) ? [pref] : A.AUTO_AGENT_IDS;
  for (const id of ids) {
    if (id === "copilot" && process.platform === "win32") {
      const pathStr = TM.resolveWindowsProgram("copilot", { arch: process.arch, env: process.env, exists: isExecutable });
      if (pathStr) return { agent: id, pathStr };
      continue;
    }
    const names = A.AGENTS[id].names.map(n => process.platform === "win32" ? n + ".exe" : n);   // .cmd/.bat would need a shell: refused on purpose
    for (const dir of (process.env.PATH || "").split(path.delimiter)) for (const n of names) { const c = path.join(dir, n); if (path.isAbsolute(c) && isExecutable(c)) return { agent: id, pathStr: c }; }
    if (process.platform !== "win32") {   // an app opened from Finder does not inherit the terminal's PATH (nvm, global npm): ask the login shell
      try {
        const name = A.AGENTS[id].names[0];
        const command = id === "copilot" ? `command -v ${name} && printf '%s\\n' "$PATH"` : `command -v ${name}`;
        const lines = execFileSync(process.env.SHELL || "/bin/zsh", ["-lic", command], { timeout: 6000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trimEnd().split("\n");
        const loginPath = id === "copilot" ? lines.pop() : undefined, pathStr = lines.pop();
        if (path.isAbsolute(pathStr || "") && isExecutable(pathStr)) return { agent: id, pathStr, ...(loginPath ? { loginPath } : {}) };
      } catch { /* no login shell or not installed */ }
    }
  }
  return null;
}
const labelOf = agent => agent === "fake" ? tr("test agent") : A.AGENTS[agent]?.label || agent;

module.exports = { findAgent, isExecutable, labelOf };
