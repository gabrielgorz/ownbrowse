// A factory-owned view, independent of the cloneable interface and above native tabs.
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const { dataUrl, isolatedView } = require("./internalpages.js");
const { tr } = require("./i18n.js");
const esc = s => s.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

module.exports = function createUpdateBanner({ win, file, openRelease, install }) {
  let view, info, dismissed, suppressed = false, url;
  try { dismissed = fs.readFileSync(file, "utf8"); } catch { /* no previous dismissal */ }

  function position() {
    if (!view || !view.getVisible()) return;
    const [w, h] = win.getContentSize(), width = Math.min(340, w - 24);
    view.setBounds({ x: w - width - 12, y: h - 104, width, height: 92 });
  }

  function sync(hide) {
    suppressed = hide;
    const shown = !hide && !!info && info.version !== dismissed;
    if (shown) {
      // Re-adding an existing child puts it above newly attached tabs.
      win.contentView.addChildView(view);
      view.setVisible(true);
      position();
    } else view?.setVisible(false);
  }

  function action(e, verb) {
    if (!view || !view.getVisible() || e.sender !== view.webContents ||
        e.senderFrame !== view.webContents.mainFrame || e.senderFrame.url !== url) return;
    if (verb === "dismiss") {
      dismissed = info.version;
      try { fs.writeFileSync(file + ".tmp", dismissed); fs.renameSync(file + ".tmp", file); } catch { /* still dismiss for this session */ }
      sync(suppressed);
    } else if (verb === "notes" || (verb === "update" && info.code?.state !== "ready")) {
      openRelease();
      win.webContents.focus();
    } else if (verb === "update") install(info.version);
  }
  ipcMain.on("update-banner-action", action);
  win.on("resize", position);
  win.on("closed", () => {
    ipcMain.removeListener("update-banner-action", action);
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  });

  function render(next) {
    info = next;
    if (info && info.version !== dismissed) {
      if (!view) {
        view = isolatedView("update-banner", path.join(__dirname, "../preload/update-banner-preload.js"));
        view.setVisible(false);
        view.setBorderRadius(10);
      }
      const page = dataUrl(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  body { margin:0; padding:10px 12px; box-sizing:border-box; height:100vh; background:#20202a; color:#fff; border:1px solid #636375; border-radius:10px; font:13px system-ui; }
  p { margin:0 0 6px; }
  nav { display:flex; gap:6px; flex-wrap:wrap; }
  button { border:1px solid #77778c; border-radius:5px; background:#333343; color:inherit; padding:4px 7px; font:inherit; cursor:pointer; }
  button:first-child { background:#42428b; }
</style>
<p><strong>${esc(tr("Version {0} is available.", info.version))}</strong>${info.code?.state === "ready" ? "" : " · " + esc(tr("Full installer required"))}</p>
<nav><button id="update">${esc(tr("Update app"))}</button><button id="notes">${esc(tr("What changed"))}</button><button id="dismiss">${esc(tr("Not now"))}</button></nav>`);
      if (url !== page) {
        url = page;
        view.webContents.loadURL(url).catch(() => {});
      }
    }
    sync(suppressed);
  }
  return { render, sync };
};
