// The installed browser uses this host-only helper. No installer is executed here.
const { saveVerified } = require("./install-file.cjs");
const path = require("node:path");
const { checkUpdate, downloadUpdate } = require("./source.cjs");

async function main() {
  const [mode, current, directory, version, sha256] = process.argv.slice(2);
  if (mode !== "check" && mode !== "download") throw new Error("Invalid update operation");
  const target = { platform: process.platform, arch: process.arch };
  const candidate = await checkUpdate({ target, current });
  if (mode === "check") return candidate;
  if (!directory || !path.isAbsolute(directory) || !candidate
      || candidate.version !== version || candidate.sha256 !== sha256) {
    throw new Error("Update no longer matches the approved package");
  }
  await saveVerified(directory, candidate.file, await downloadUpdate(candidate));
  return { file: candidate.file };
}

main().then(result => console.log(JSON.stringify(result))).catch(() => {
  process.stderr.write("Ownbrowse update unavailable\n");
  process.exitCode = 1;
});
