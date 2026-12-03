// A small host for isolated built-in pages (welcome, library): an in-memory session that only serves data:, no permissions, no navigation, no popups,
// plus one bridge whose calls are checked in main (who asks, which verb, what argument). The page can never reach the network, Node or a file.
const { WebContentsView, session, ipcMain } = require("electron");
const dataUrl = html => "data:text/html;charset=utf-8," + encodeURIComponent(html);
function isolatedView(part, preload) {   // no "persist:": nothing stays on disk
  const ses = session.fromPartition(part);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(data|devtools):/.test(d.url) })); ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false);
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: part, preload } });
  view.webContents.on("will-navigate", e => e.preventDefault()); view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return view;
}
// ipcMain.handle(channel, (verb, arg)): findTab(webContentsId) says which tab that page belongs to (or nothing: refused); allowed(tab) is its whitelist of verbs;
// the argument must be a plain object, and run(tab, verb, arg) validates its fields. It returns { ok, data? }; any refusal or error is { ok: false }.
function bridge(channel, findTab, allowed, run) {
  ipcMain.handle(channel, async (e, verb, arg = {}) => {
    const tab = findTab(e.sender.id);
    if (!tab || typeof verb !== "string" || !allowed(tab).includes(verb) || !arg || typeof arg !== "object" || Array.isArray(arg)) return { ok: false };
    try { return await run(tab, verb, arg); } catch { return { ok: false }; }
  });
}
module.exports = { dataUrl, isolatedView, bridge };
