// Page basics, wiring: right-click menu, zoom per origin (userData/zoom.json), print, reopen closed tab. Rules live in pageux.js.
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const { Menu, clipboard } = require("electron");
const RULES = require("./pageux.js");
const { isAllowed } = require("./url.js");

module.exports = function createPageUx({ DATA_DIR, settings, activeWC, openIn, notify }) {
  const FILE = path.join(DATA_DIR, "zoom.json");
  let zoom = {}; try { zoom = RULES.cleanZoom(JSON.parse(fs.readFileSync(FILE, "utf8"))); } catch { /* none yet */ }
  const saveZoom = () => { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(FILE + ".tmp", JSON.stringify({ version: 1, origins: zoom }, null, 2)); fs.renameSync(FILE + ".tmp", FILE); } catch (e) { console.error(tr("could not save the zoom levels:"), e.message); } };
  const originOf = wc => { try { const u = new URL(wc.getURL()); return u.protocol === "http:" || u.protocol === "https:" ? u.origin : ""; } catch { return ""; } };
  const closed = [];
  const host = {
    zoom, closed, print: wc => wc.print(), popup: (m, window) => m.popup({ window }),   // the selftest replaces these two (a real one opens a system dialog / menu)
    applyZoom(wc) { const o = originOf(wc); if (o) wc.setZoomFactor(zoom[o] || 1); },
    zoomBy(dir, wc = activeWC()) {
      const o = wc && originOf(wc); if (!o) return;
      const f = RULES.zoomStep(wc.getZoomFactor(), dir);
      wc.setZoomFactor(f); RULES.setZoom(zoom, o, f); saveZoom();
      notify(tr("Zoom"), `${Math.round(f * 100)}%`);
    },
    printPage(wc = activeWC()) { if (wc) host.print(wc); },
    onClosed(a) { RULES.pushClosed(closed, a); },
    reopen() { const c = closed.pop(); if (c) openIn(c.url, c.space); return !!c; },
    // Called for every page tab (never terminal, panel or welcome tabs).
    attach(wc, newTab, ownerWindow) {
      wc.on("did-navigate", () => host.applyZoom(wc));
      wc.on("context-menu", (_e, p) => {
        const act = {
          "open-link": a => newTab(a), "copy-link": a => clipboard.writeText(a), "open-image": a => newTab(a), "copy-image-url": a => clipboard.writeText(a),
          "save-image": a => wc.downloadURL(a),   // the download path of the session: safe name, downloads folder
          "replace-word": a => wc.replaceMisspelling(a), cut: () => wc.cut(), copy: () => wc.copy(), paste: () => wc.paste(), "select-all": () => wc.selectAll(),
          search: a => newTab(String(settings()?.search || "https://www.google.com/search?q=%s").replace("%s", encodeURIComponent(a))),
          back: () => wc.navigationHistory.goBack(), forward: () => wc.navigationHistory.goForward(), reload: () => wc.reload(),
          print: () => host.print(wc), inspect: () => wc.inspectElement(p.x, p.y),
        };
        const links = new Set(["open-link", "copy-link", "open-image", "copy-image-url", "save-image"]);   // the address comes from the page: checked again
        const items = RULES.menuModel(p, { canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward() })
          .map(i => i === "sep" ? { type: "separator" } : { label: i.label, enabled: i.enabled !== false, click: () => { if (act[i.id] && (!links.has(i.id) || isAllowed(i.arg))) act[i.id](i.arg); } });
        host.popup(Menu.buildFromTemplate(items), ownerWindow());
      });
    },
  };
  return host;
};
