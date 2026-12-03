// Run with electron test/update-banner.cjs. No app profile, external requests or real downloads.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow, WebContentsView } = require("electron");
const createBanner = require("../src/main/updatebannerhost.js");
const { setLanguage } = require("../src/main/i18n.js");

const data = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-banner-"));
app.setPath("userData", data);
const file = path.join(data, "dismissed");
const info = { version: "9.9.9", code: { state: "full" } };
app.whenReady().then(async () => {
  setLanguage("pt-BR");
  let opened = 0, installed = null;
  const fixture = () => {
    const win = new BrowserWindow({ width: 720, height: 440, show: false, webPreferences: { backgroundThrottling: false } });
    const page = new WebContentsView();
    win.contentView.addChildView(page);
    win.on("closed", () => page.webContents.close());
    const banner = createBanner({ win, file, openRelease: () => opened++, install: version => { installed = version; } });
    return { win, page, banner };
  };
  let { win, page, banner } = fixture();
  assert.equal(win.contentView.children.at(-1), page);
  banner.render(info);
  const view = win.contentView.children.at(-1);
  const js = code => view.webContents.executeJavaScript(code);
  assert.notEqual(view, page);
  assert.match(await js("document.body.textContent"), /A versão 9\.9\.9 está disponível.*Requer o instalador completo/s);
  assert.equal(opened, 0);
  assert.equal(installed, null);
  const click = async id => {
    await js(`document.getElementById("${id}").click()`);
    await new Promise(resolve => setTimeout(resolve, 80));
  };
  await click("notes");
  await click("update");
  assert.equal(opened, 2);
  assert.equal(installed, null);
  const tab = new WebContentsView();
  win.contentView.addChildView(tab);
  banner.sync(false);
  assert.equal(win.contentView.children.at(-1), view);
  tab.webContents.close();
  win.contentView.removeChildView(tab);
  banner.sync(true);
  assert.equal(view.getVisible(), false);
  banner.sync(false);
  assert.equal(view.getVisible(), true);
  for (const width of [720, 1280]) {
    win.setContentSize(width, 480);
    banner.sync(false);
    const bounds = view.getBounds();
    assert.equal(bounds.x + bounds.width, width - 12);
    assert.equal(bounds.y + bounds.height, 468);
    assert.equal(await js("[...document.querySelectorAll('button')].every(b => b.getBoundingClientRect().bottom <= innerHeight)"), true);
  }
  await click("dismiss");
  assert.equal(view.getVisible(), false);
  assert.equal(fs.readFileSync(file, "utf8"), info.version);
  ({ win, page, banner } = (() => { const next = fixture(); win.destroy(); return next; })());
  banner.render(info);
  assert.equal(win.contentView.children.at(-1), page);
  banner.render({ version: "9.9.10", code: { state: "ready" } });
  const nextView = win.contentView.children.at(-1);
  assert.notEqual(nextView, page);
  assert.equal(installed, null);
  await nextView.webContents.executeJavaScript("document.querySelector('#update').click()");
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(installed, "9.9.10");
  console.log("OK update banner: stacking, layout, dismissal across windows, new version, and explicit actions");
  win.destroy();
}).catch(error => { console.error(error); app.exit(1); });
app.on("will-quit", () => fs.rmSync(data, { recursive: true, force: true }));
