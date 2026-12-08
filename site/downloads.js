// Only a complete production CEF release gets direct installer links.
function stableDownloads(release) {
  if (release?.draft !== false || release.prerelease !== false || !Array.isArray(release.assets)) return null;
  const match = /^v((?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8}))$/.exec(release.tag_name);
  if (!match || match[0] !== release.tag_name) return null;
  const version = match[1];
  const [major, minor] = version.split(".").map(Number);
  if (!major && minor < 3) return null;
  const base = "https://github.com/gabrielgorz/ownbrowse/releases/download/" + release.tag_name + "/";
  const suffixes = {mac: "mac-arm64.dmg", win: "win-x64.exe", deb: "linux-amd64.deb", appimage: "linux-x86_64.AppImage"};
  const names = Object.values(suffixes).map(s => "Ownbrowse-" + version + "-" + s);
  names.push("SHA256SUMS.txt", ...["darwin-arm64-dmg", "win32-x64-exe", "linux-x64-deb", "linux-x64-AppImage"].map(id => "ownbrowse-cef-" + id + ".json"));
  const assets = new Map();
  for (const name of names) {
    const found = release.assets.filter(asset => asset?.name === name);
    if (found.length !== 1 || found[0].browser_download_url !== base + name ||
        !Number.isSafeInteger(found[0].size) || found[0].size <= 0) return null;
    assets.set(name, found[0]);
  }
  return Object.fromEntries(Object.entries(suffixes).map(([os, suffix]) => [os, assets.get("Ownbrowse-" + version + "-" + suffix)]));
}

if (typeof module !== "undefined") module.exports = { stableDownloads };
else fetch("https://api.github.com/repos/gabrielgorz/ownbrowse/releases/latest")
  .then(response => response.ok ? response.json() : null)
  .then(release => {
    const links = stableDownloads(release);
    if (!links) return;
    for (const button of document.querySelectorAll("#dl a")) {
      const file = links[button.dataset.os];
      button.href = file.browser_download_url;
      button.lastElementChild.textContent = Math.round(file.size / 1048576) + " MB ↓";
    }
    document.getElementById("ver").textContent = "Stable Rust + CEF · " + release.tag_name;
  }).catch(() => {});
