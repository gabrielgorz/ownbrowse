// Only stages a matching, verified official installer. Opening it is a separate user choice.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { download, hostOk, local, parse } = require("./updatedownload.js");
const { installerName, installerAddress } = require("./updates.js");
const { parseSums } = require("./codeupdate.js");
const { tr } = require("./i18n.js");

const MAX_INSTALLER = 512 * 1024 * 1024;

module.exports = function createInstallerUpdate({ session, dialog, shell, TEST_MODE }) {
  let busy = false;
  return async function updateInstaller(win, release, openRelease) {
    if (busy) return { ok: false };
    busy = true;
    let dir, cancel, retained = false;
    try {
      const name = installerName(release.version, process.platform, process.arch, !!process.env.APPIMAGE);
      const { installer, sums } = release.assets;
      const fixture = parse(process.env.OWNBROWSE_UPDATE_API);
      const matches = (address, name) => installerAddress(address, release.url, name) ||
        (local(fixture, TEST_MODE) && address === fixture.origin + "/dl/" + name);
      if (!name || !matches(installer, name) || !matches(sums, "SHA256SUMS.txt")) {
        const answer = await dialog.showMessageBox(win, {
          message: tr("No compatible installer could be found for this release."),
          buttons: [tr("Close"), tr("What changed")], defaultId: 0, cancelId: 0, noLink: true,
        });
        if (answer.response === 1 && !win.isDestroyed()) openRelease(release.url);
        return { ok: false };
      }
      const consent = await dialog.showMessageBox(win, {
        type: "question", message: tr("Download the full Ownbrowse installer for version {0}?", release.version),
        detail: name, buttons: [tr("Cancel"), tr("Download")], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (consent.response !== 1 || win.isDestroyed()) return { ok: false };
      cancel = new AbortController();
      const progress = new AbortController();
      const waiting = dialog.showMessageBox(win, {
        message: tr("Downloading and checking the installer…"), buttons: [tr("Cancel")], signal: progress.signal,
      }).then(() => { if (!progress.signal.aborted) cancel.abort(); }, () => cancel.abort());
      const get = (url, max, timeout, options) => download(session, url, {
        max, timeout, signal: cancel.signal, exactLength: true, ...options,
        redirect: to => {
          const target = parse(to);
          if (!target || target.username || target.password || target.hash) return false;
          if (local(parse(url), TEST_MODE)) return target.origin === fixture.origin && to === url;
          return to === url || (hostOk(target, false) && !target.port && target.hostname !== "github.com" && target.pathname !== "/");
        },
      });
      let file;
      try {
        const checksums = await get(sums, 256 * 1024, 8000);
        // Reject ambiguous entries, even if one of them would match the downloaded bytes.
        const entries = checksums.toString("utf8").split(/\r?\n/).map(line => parseSums(line)[name]).filter(Boolean);
        if (entries.length !== 1) throw new Error("missing or duplicate checksum");
        dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ownbrowse-installer-"));
        file = path.join(dir, name);
        const hash = createHash("sha256");
        await get(installer, MAX_INSTALLER, 120000, { hash, output: () => fs.createWriteStream(file, { flags: "wx", mode: 0o600 }) });
        if (hash.digest("hex") !== entries[0]) throw new Error("checksum mismatch");
      } finally {
        progress.abort();
        await waiting;
      }
      if (cancel.signal.aborted || win.isDestroyed()) return { ok: false };
      const linux = process.platform === "linux";
      const detail = process.platform === "darwin" ? tr("Open the disk image and replace Ownbrowse.app in Applications. Do not uninstall Ownbrowse first.")
        : process.platform === "win32" ? tr("Open the installer and install over the existing Ownbrowse installation.")
        : name.endsWith(".AppImage") ? tr("Move the verified AppImage to your preferred folder, mark it executable, and launch it yourself. Ownbrowse will only show the file.")
        : tr("Use your package manager to install the verified .deb over the existing installation.");
      const answer = await dialog.showMessageBox(win, {
        message: tr("The verified installer is ready."), detail,
        buttons: [tr("Cancel"), linux ? tr("Show file") : tr("Open installer")], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (answer.response !== 1 || win.isDestroyed()) return { ok: false };
      if (linux) shell.showItemInFolder(file);
      else if (await shell.openPath(file)) throw new Error("installer not opened");
      // The system or the user can still need the file after the browser exits.
      retained = true;
      return { ok: true };
    } catch {
      if (!cancel?.signal.aborted && !win.isDestroyed()) await dialog.showMessageBox(win, { type: "error", message: tr("The installer could not be downloaded, verified or opened. No update was applied.") });
      return { ok: false };
    } finally {
      try { if (dir && !retained) await fs.promises.rm(dir, { recursive: true, force: true }); }
      catch (error) { console.warn("Could not clean the installer staging directory:", error.code); }
      finally { busy = false; }
    }
  };
};
