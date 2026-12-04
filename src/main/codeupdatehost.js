// Code-only update: download, verify, unpack into userData/code/<version>. Only runs when the person clicks; nothing it unpacks is run until the next start.
// SECURITY: the pack is untrusted bytes. Download only from this repository's release URLs (redirects only to GitHub's hosts), cap the size, check the SHA-256 against BOTH the manifest
// and SHA256SUMS.txt, read the tar with the strict reader of codeupdate.js, write into a .tmp folder, check it, then rename. Any failure leaves the current code untouched.
// Honest limit (unsigned): integrity rests on TLS to GitHub plus these checksums; whoever controls the release can ship code, as with the installer.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { ipcMain } = require("electron");
const CU = require("./codeupdate.js");
const { target, manifestName, packName, matchesRuntime } = require("./codeprotocol.js");
const runtime = require(path.join(require("electron").app.getAppPath(), "src/main/bundled-runtime.js"));
const { isNewer } = require("./updates.js");

const { download, hostOk, parse, local } = require("./updatedownload.js");

module.exports = function createCodeUpdate({ app, session, repo, TEST_MODE, release, isInterface, running }) {
  const dir = () => path.join(app.getPath("userData"), "code");
  let busy = false, applied = null;
  async function get(url, max, timeout) {
    const u = parse(url);
    if (!hostOk(u, TEST_MODE) || !(local(u, TEST_MODE) || u.hostname === "github.com" && u.pathname.startsWith(`/${repo()}/releases/download/`))) throw new Error("not a release address");
    return download(session, url, { max, timeout, redirect: to => hostOk(parse(to), TEST_MODE) });
  }
  function assets(rel) {
    if (!runtime || !rel?.assets) return null;
    const a = rel.assets, base = rel.url.replace("/releases/tag/", "/releases/download/") + "/";
    const names = { manifest: manifestName(target), sums: "SHA256SUMS.txt", pack: packName(rel.version, target) };
    if (!Object.entries(names).every(([key, name]) => {
      if (a[key] === base + name) return true;
      const url = parse(a[key]);
      return local(url, TEST_MODE) && url?.href === new URL(name, a.manifest).href;
    })) return null;
    return a;
  }
  const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
  async function manifestOf(rel, a, sums) {
    const bytes = await get(a.manifest, 16 * 1024, 8000);
    if (hash(bytes) !== sums[manifestName(target)]) throw new Error(tr("the download does not match its checksums: refused"));
    const m = CU.readManifest(JSON.parse(bytes.toString("utf8")));
    return m?.version === rel.version && m.sha256 === sums[m.file] ? m : null;
  }
  const sumsOf = async a => CU.parseSums((await get(a.sums, 256 * 1024, 8000)).toString("utf8"));

  // After a check found a newer release: can its code pack be used here? { state: "ready", size } | { state: "full" } (needs the full installer)
  async function inspect(rel) {
    try {
      const a = assets(rel), m = a && await manifestOf(rel, a, await sumsOf(a));
      if (m && matchesRuntime(m.runtime, runtime) && isNewer(m.version, running()) && isNewer(m.version, app.getVersion())) return { state: "ready", size: m.size };
    } catch { /* a missing or invalid pack never hides the full installer */ }
    return { state: "full" };
  }
  async function install(rel) {
    const a = assets(rel), sums = a && await sumsOf(a), m = a && await manifestOf(rel, a, sums);
    if (!m) throw new Error(tr("this release has no code pack"));
    if (!matchesRuntime(m.runtime, runtime)) throw new Error(tr("this version needs the full installer"));
    if (!isNewer(m.version, running()) || !isNewer(m.version, app.getVersion())) throw new Error(tr("this version is not newer than the one running"));
    let cur = null; try { cur = CU.clean(JSON.parse(fs.readFileSync(path.join(dir(), "current.json"), "utf8"))); } catch { /* no update installed yet */ }
    if (cur?.badVersions.includes(m.version)) throw new Error(tr("this version failed to start before and is not tried again"));
    if ([cur?.version, cur?.previous].includes(m.version)) throw new Error(tr("this version is not newer than the one running"));
    const pack = await get(a.pack, CU.MAX_PACK, 120000), sha = hash(pack);
    if (pack.length !== m.size || sha !== m.sha256 || sha !== sums[m.file]) throw new Error(tr("the download does not match its checksums: refused"));
    const files = CU.readTar(CU.gunzip(pack)), tmp = path.join(dir(), `${m.version}.tmp`), final = path.join(dir(), m.version);
    fs.rmSync(tmp, { recursive: true, force: true });
    try {
      for (const f of files) { const to = path.join(tmp, f.name); if (!to.startsWith(tmp + path.sep)) throw new Error("unsafe path"); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, f.data); }
      if (JSON.parse(fs.readFileSync(path.join(tmp, "package.json"), "utf8")).version !== m.version) throw new Error(tr("the pack holds another version than the manifest"));
      if (!CU.REQUIRED.every(f => fs.statSync(path.join(tmp, f), { throwIfNoEntry: false })?.isFile())) throw new Error(tr("the pack is incomplete"));
      fs.writeFileSync(path.join(tmp, "code-v2-manifest.json"), JSON.stringify(m));
      fs.rmSync(final, { recursive: true, force: true }); fs.renameSync(tmp, final);
    } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
    const next = { version: m.version, previous: cur?.version || null, badVersions: cur?.badVersions || [] }, file = path.join(dir(), "current.json");
    fs.writeFileSync(file + ".tmp", JSON.stringify(next)); fs.renameSync(file + ".tmp", file);
    return m.version;
  }

  // The interface asks (only the interface window; a page or a plugin cannot).
  async function start(version) {
    const rel = release(); if (!rel || (version && rel.version !== version)) return { ok: false, error: tr("no newer version is known: check for updates first") };
    if (busy) return { ok: false, error: tr("an update is already running") };
    busy = true;
    try { applied = await install(rel); return { ok: true, version: applied }; }
    catch (err) { return { ok: false, error: String(err.message || err).slice(0, 160) }; }
    finally { busy = false; }
  }
  function restart() { if (!applied) return false; app.relaunch(); app.quit(); return true; }
  ipcMain.handle("code-update-start", e => isInterface(e) ? start() : { ok: false, error: "" });
  ipcMain.handle("code-update-restart", e => isInterface(e) && restart());   // quit() lets before-quit stop the terminals first

  // main.js calls this when the interface has loaded: this start of an updated code is good, so the attempts counter goes back to zero.
  function markBootOk() {
    const b = globalThis.ownbrowseBoot; if (!b) return;
    try { fs.writeFileSync(path.join(b.dir, "boot-state.json"), JSON.stringify({ version: b.version, attempts: 0 })); } catch { /* the counter stays: worst case one extra fallback */ }
  }
  return { inspect, install, start, restart, markBootOk };
};
