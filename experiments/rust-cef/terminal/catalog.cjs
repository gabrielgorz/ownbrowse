// Reads only the proposal bytes supplied by the host. Listing a profile never starts it.
const fs = require("node:fs");
const path = require("node:path");
const tm = require("../../../src/main/terminals.js");

function catalog(document, home, env, platform, fixture) {
  const exists = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
  const resolve = command => {
    if (platform === "win32") {
      return tm.resolveWindowsProgram(command, { arch: process.arch, env, exists, fullPathOnly: fixture });
    }
    const paths = [];
    if (path.isAbsolute(command)) paths.push(command);
    else if (!fixture && path.basename(command) === command) {
      const dirs = (env.PATH || "").split(path.delimiter).filter(dir => path.isAbsolute(dir));
      // Finder can omit the native Claude installer's bin directory from PATH.
      if (command === "claude") dirs.push(path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin");
      paths.push(...dirs.map(dir => path.join(dir, command)));
    }
    return paths.find(file => {
      try { fs.accessSync(file, fs.constants.X_OK); return exists(file); } catch { return false; }
    });
  };
  const {valid} = tm.cleanProposals(document);
  const builtins = tm.builtins({shell: "", hasClaude: !fixture && resolve("claude"),
    hasCopilot: !fixture && platform === "win32" && resolve("copilot")}).filter(p => !p.isShell);
  return [...builtins, ...valid].flatMap(p => {
    const command = resolve(p.command);
    return command ? [{name:p.name, command, args:p.args, cwd:tm.expandCwd(p.cwd, home)}] : [];
  });
}

if (require.main === module) {
  const [home, mode] = process.argv.slice(2);
  let document;
  try { document = JSON.parse(fs.readFileSync(0, "utf8")); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
  process.stdout.write(JSON.stringify(catalog(document, home, process.env, process.platform, mode === "fixture")));
}
module.exports = { catalog };
