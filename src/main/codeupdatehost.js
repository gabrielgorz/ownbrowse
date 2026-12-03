// Code-only update: download, verify, unpack into userData/code/<version>. Only runs when the person clicks; nothing it unpacks is run until the next start.
// SECURITY: the pack is untrusted bytes. Download only from this repository's release URLs (redirects only to GitHub's hosts), cap the size, check the SHA-256 against BOTH the manifest
// and SHA256SUMS.txt, read the tar with the strict reader of codeupdate.js, write into a .tmp folder, check it, then rename. Any failure leaves the current code untouched.
// Honest limit (unsigned): integrity rests on TLS to GitHub plus these checksums; whoever controls the release can ship code, as with the installer.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { net, ipcMain } = require("electron");
const CU = require("./codeupdate.js");
const { isNewer } = require("./updates.js");

const REDIRECT_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];

module.exports = function createCodeUpdate({ app, session, repo, TEST_MODE, release, isInterface, running }) {
  const dir = () => path.join(app.getPath("userData"), "code");
  const hostOk = u => u.protocol === "https:" && REDIRECT_HOSTS.includes(u.hostname) || (TEST_MODE && u.protocol === "http:" && u.hostname === "127.0.0.1");
  const parse = s => { try { return new URL(s); } catch { return null; } };
  const firstOk = s => { const u = parse(s); return !!u && hostOk(u) && (TEST_MODE && u.hostname === "127.0.0.1" || (u.hostname === "github.com" && u.pathname.startsWith(`/${repo()}/releases/download/`))); };
  let busy = false, applied = null;

  function get(url, max, timeout = 20000) {   // -> Buffer; redirects are checked one by one, no cookies
    return new Promise((resolve, reject) => {
      if (!firstOk(url)) return reject(new Error("not a release address"));
      const req = net.request({ url, session: session.fromPartition("update-check"), redirect: "manual", useSessionCookies: false });
      const chunks = []; let size = 0, hops = 0;
      const fail = e => { clearTimeout(timer); try { req.abort(); } catch { /* done */ } reject(e); }, timer = setTimeout(() => fail(new Error("timeout")), timeout);
      req.on("redirect", (_s, _m, to) => { const u = parse(to); if (!u || !hostOk(u) || ++hops > 5) return fail(new Error("redirect refused")); req.followRedirect(); });
      req.on("response", res => {
        if (res.statusCode !== 200) return fail(new Error(`HTTP ${res.statusCode}`));
        res.on("data", c => { size += c.length; if (size > max) return fail(new Error("too big")); chunks.push(c); });
        res.on("end", () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); }); res.on("error", fail);
      });
      req.on("error", fail); req.end();
    });
  }
  const assets = rel => { const a = rel?.assets || {}, d = x => (a[x] || "").replace(/[^/]*$/, ""); return a.manifest && a.sums && a.pack && d("manifest") === d("sums") && d("sums") === d("pack") ? a : null; };
  const manifestOf = async rel => { const a = assets(rel); if (!a) return null; const m = CU.readManifest(JSON.parse((await get(a.manifest, 16 * 1024, 8000)).toString("utf8"))); return m && m.version === rel.version ? m : null; };

  // After a check found a newer release: can its code pack be used here? { state: "ready", size } | { state: "full" } (needs the full installer)
  async function inspect(rel) {
    try { const m = await manifestOf(rel); return m && m.electron === process.versions.electron && isNewer(m.version, running()) ? { state: "ready", size: m.size } : { state: "full" }; } catch { return { state: "full" }; }
  }
  async function install(rel) {
    const a = assets(rel), m = await manifestOf(rel);
    if (!a || !m) throw new Error(tr("this release has no code pack"));
    if (m.electron !== process.versions.electron) throw new Error(tr("this version needs the full installer"));
    if (!isNewer(m.version, running()) || !isNewer(m.version, app.getVersion())) throw new Error(tr("this version is not newer than the one running"));
    let cur = null; try { cur = CU.clean(JSON.parse(fs.readFileSync(path.join(dir(), "current.json"), "utf8"))); } catch { /* no update installed yet */ }
    if (cur?.badVersions.includes(m.version)) throw new Error(tr("this version failed to start before and is not tried again"));
    const sums = CU.parseSums((await get(a.sums, 256 * 1024, 8000)).toString("utf8")), pack = await get(a.pack, CU.MAX_PACK, 120000);
    const sha = crypto.createHash("sha256").update(pack).digest("hex");
    if (pack.length !== m.size || sha !== m.sha256 || sha !== sums[m.file]) throw new Error(tr("the download does not match its checksums: refused"));
    const files = CU.readTar(CU.gunzip(pack)), tmp = path.join(dir(), `${m.version}.tmp`), final = path.join(dir(), m.version);
    fs.rmSync(tmp, { recursive: true, force: true });
    try {
      for (const f of files) { const to = path.join(tmp, f.name); if (!to.startsWith(tmp + path.sep)) throw new Error("unsafe path"); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, f.data); }
      if (JSON.parse(fs.readFileSync(path.join(tmp, "package.json"), "utf8")).version !== m.version) throw new Error(tr("the pack holds another version than the manifest"));
      if (!CU.REQUIRED.every(f => fs.existsSync(path.join(tmp, f)))) throw new Error(tr("the pack is incomplete"));
      fs.writeFileSync(path.join(tmp, "code-manifest.json"), JSON.stringify(m));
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
