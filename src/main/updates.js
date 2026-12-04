// Update check (opt-in): only asks GitHub which release is the latest and compares it with this version. It never downloads or installs anything.
// Pure rules here (tested with `npm test`); the request itself is made by main.js, only when the person turned it on or pressed "Check now".
const REPO_RE = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;   // owner/name; no "..", no leading dot: it goes into a URL path
const { target, manifestName, packName } = require("./codeprotocol.js");
const MAX_BODY = 200 * 1024;

function parseVersion(v) {
  const m = String(v ?? "").trim().replace(/^v/i, "").match(/^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z.-]{1,40}))?$/);
  return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || "" } : null;
}
// Is `latest` newer than `current`? A final release is newer than its own pre-release (0.2.0 > 0.2.0-beta); anything unreadable is "no".
function isNewer(latest, current) {
  const a = parseVersion(latest), b = parseVersion(current); if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a.n[i] !== b.n[i]) return a.n[i] > b.n[i];
  return !a.pre && !!b.pre;
}
const apiUrl = repo => (REPO_RE.test(repo || "") ? `https://api.github.com/repos/${repo}/releases/latest` : null);
// Match electron-builder's artifactName and the architecture spellings for each target.
function installerName(version, platform, arch, portable) {
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/.test(version) || !["arm64", "x64"].includes(arch)) return null;
  if (platform === "darwin") return `Ownbrowse-${version}-mac-${arch}.dmg`;
  if (platform === "win32") return `Ownbrowse-${version}-win-${arch}.exe`;
  if (platform === "linux") return portable
    ? `Ownbrowse-${version}-linux-${arch === "x64" ? "x86_64" : arch}.AppImage`
    : `Ownbrowse-${version}-linux-${arch === "x64" ? "amd64" : arch}.deb`;
  return null;
}
function installerAddress(address, page, name) {
  return address === page.replace(/\/releases\/tag\/([^/]+)$/, "/releases/download/$1") + "/" + name;
}
// What GitHub answered -> { version, url, name } or null. Only open this repository's page for the announced tag.
function readRelease(json, repo) {
  if (!json || typeof json !== "object" || json.draft === true || json.prerelease === true || !REPO_RE.test(repo || "")) return null;
  const tag = String(json.tag_name || ""), version = tag.replace(/^v/i, ""), url = String(json.html_url || "");
  if (!parseVersion(version) || url.length > 300) return null;
  let page;
  try { page = new URL(url); } catch { return null; }
  if (page.href !== `https://github.com/${repo}/releases/tag/${tag}` || page.href !== url) return null;
  // Asset addresses are only collected here (checked again by codeupdatehost before any download): the code pack, its manifest and the checksums.
  const assets = {}, installer = installerName(version, process.platform, process.arch, !!process.env.APPIMAGE), want = { [manifestName(target)]: "manifest", "SHA256SUMS.txt": "sums", [packName(version, target)]: "pack" };
  if (installer) want[installer] = "installer";
  for (const a of Array.isArray(json.assets) ? json.assets : []) {
    const k = Object.hasOwn(want, a?.name) ? want[a.name] : null, u = String(a?.browser_download_url || "");
    if (k && u && u.length <= 400) assets[k] = Object.hasOwn(assets, k) ? null : u;
  }
  return { version, url, name: String(json.name || "").slice(0, 80), assets };
}
// fetchText(url) -> Promise<string>. Returns { state: "newer" | "current" | "unavailable", ... }; never throws.
async function check({ repo, current, fetchText, url }) {
  const target = url || apiUrl(repo); if (!target) return { state: "unavailable", reason: "no update source" };
  try {
    const body = await fetchText(target); if (typeof body !== "string" || body.length > MAX_BODY) return { state: "unavailable", reason: "unexpected answer" };
    const release = readRelease(JSON.parse(body), repo); if (!release) return { state: "unavailable", reason: "no release" };
    return isNewer(release.version, current) ? { state: "newer", ...release } : { state: "current", version: release.version };
  } catch (e) { return { state: "unavailable", reason: String(e.message || e).slice(0, 120) }; }
}
module.exports = { REPO_RE, MAX_BODY, parseVersion, isNewer, apiUrl, installerName, installerAddress, readRelease, check };
