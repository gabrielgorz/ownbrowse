const { spawnSync } = require("node:child_process");
const path = require("node:path");

const python = process.platform === "win32" ? "python" : "python3";
const result = spawnSync(python, [path.join(__dirname, "start-rust-cef.py"), ...process.argv.slice(2)], { stdio: "inherit" });
if (result.error) console.error(`Could not run ${python}: ${result.error.message}`);
process.exitCode = result.status ?? 1;
