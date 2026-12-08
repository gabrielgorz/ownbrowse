const path = require("node:path");
const { saveVerified, verifiedHandoff } = require("./install-file.cjs");
const { createUpdateSource } = require("./source.cjs");
const channel = require("./channel.json");
const { checkUpdate, downloadUpdate, downloadUi } = createUpdateSource(fetch, channel);

async function main() {
  const [mode, current, directory, approvedJson, host] = process.argv.slice(2);
  const target = { platform: process.platform, arch: process.arch, portable: Boolean(process.env.APPIMAGE) };
  if (mode === "check") {
    const candidate = await checkUpdate({ target, current, host });
    if (!candidate) return null;
    const tag = (channel === "stable" ? "v" : "experimental-rust-cef-") + candidate.version;
    return { ...candidate, notes: "https://github.com/gabrielgorz/ownbrowse/releases/tag/" + tag };
  }
  if (!directory || !path.isAbsolute(directory)) throw Error("Invalid update directory");
  const approved = JSON.parse(approvedJson);
  if (mode === "open" || mode === "reveal") {
    await verifiedHandoff(directory, approved, mode);
    return { opened: true };
  }
  if (mode !== "download" && mode !== "download-ui") throw Error("Invalid update operation");
  const candidate = await checkUpdate({ target, current, host });
  if (!candidate || !Object.keys(candidate).every(key => approved[key] === candidate[key])) {
    throw new Error("Update no longer matches the approved package");
  }
  if (mode === "download-ui") return downloadUi(candidate);
  await saveVerified(directory, candidate.file, await downloadUpdate(candidate));
  return { file: candidate.file };
}

main().then(result => console.log(JSON.stringify(result))).catch(() => {
  process.stderr.write("Ownbrowse update unavailable\n");
  process.exitCode = 1;
});
