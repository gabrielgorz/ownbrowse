// Development only (macOS): `npm start` runs the stock Electron.app, whose Dock label and menu bar say "Electron".
// This renames that bundle's display name to the project's name (it only edits node_modules, never your files, and is safe to run again).
// The packaged installers already carry the right name.
const fs = require("node:fs"), path = require("node:path");
if (process.platform !== "darwin") process.exit(0);
const name = require("../package.json").build?.productName || "Ownbrowse";
const plist = path.join(__dirname, "..", "node_modules", "electron", "dist", "Electron.app", "Contents", "Info.plist");
if (!fs.existsSync(plist)) process.exit(0);
let xml = fs.readFileSync(plist, "utf8"), changed = false;
for (const key of ["CFBundleName", "CFBundleDisplayName"]) {
  const re = new RegExp(`(<key>${key}</key>\\s*<string>)([^<]*)(</string>)`);
  if (re.test(xml)) { if (xml.match(re)[2] !== name) { xml = xml.replace(re, `$1${name}$3`); changed = true; } }
  else { xml = xml.replace("</dict>", `\t<key>${key}</key>\n\t<string>${name}</string>\n</dict>`); changed = true; }
}
if (changed) { fs.writeFileSync(plist, xml); try { require("node:child_process").execFileSync("touch", [path.join(plist, "..", "..")]); } catch { /* the Dock reads the new name on the next launch anyway */ } console.log(`Dev app name set to ${name}`); }
