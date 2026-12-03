// electron-builder afterPack hook (macOS): sign the whole app bundle "ad hoc" (no certificate, free).
// Without it the bundle keeps the signature of the stock Electron binary, which no longer matches the renamed and modified app, and macOS on Apple silicon
// then says the app "is damaged and can't be opened" (with no way to open it from Settings). With an ad hoc signature macOS shows the usual
// "unidentified developer" warning instead, which the person can allow in System Settings > Privacy & Security.
const { execFileSync } = require("node:child_process");
const path = require("node:path");
exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });   // fail the build if it is not valid
  console.log(`ad hoc signed and verified: ${app}`);
};
