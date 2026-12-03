// Run with: node_modules/.bin/electron test/electron-reset.cjs [--fail-reload]
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow, dialog } = require("electron");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-reset-ipc-"));
const config = process.env.OWNBROWSE_HOME = path.join(root, "config");
const data = process.env.OWNBROWSE_DATA = path.join(root, "data");
const downloads = path.join(root, "downloads");
for (const dir of [config, data, downloads]) fs.mkdirSync(dir);
app.setPath("downloads", downloads);
process.once("exit", () => fs.rmSync(root, { recursive: true, force: true }));

const src = path.join(__dirname, "../src");
const clone = path.join(config, "interface");
fs.cpSync(path.join(src, "shell"), clone, { recursive: true });
fs.writeFileSync(path.join(clone, "interface.json"), JSON.stringify({ api: require("../src/main/layers.js").API_INTERFACE }));
fs.writeFileSync(path.join(config, "settings.json"), '{"check_updates":false,"language":"en"}');
const css = path.join(config, "style.css"), original = "/* synthetic reset fixture */";
fs.writeFileSync(css, original);

const waitFor = async predicate => {
  for (let i = 0; i < 100; i++) {
    const result = await predicate();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for the reset UI");
};

require("../src/main/main.js");
app.whenReady().then(async () => {
  const win = BrowserWindow.getAllWindows()[0];
  const run = code => win.webContents.executeJavaScript(code);
  await waitFor(() => !win.webContents.isLoadingMainFrame());
  assert.equal(require("node:url").fileURLToPath(win.webContents.getURL()), path.join(clone, "index.html"));
  const prompts = [];
  let response = 0;
  // Stub only the native dialog response, not the menu, preload or IPC.
  dialog.showMessageBox = async (parent, options) => {
    assert.equal(parent, win);
    prompts.push(options);
    return { response };
  };
  async function clickReset() {
    await run('document.querySelector("#config").click()');
    const count = prompts.length;
    await waitFor(() => run(`(() => {
      const button = [...document.querySelectorAll("button")].find(b => b.textContent === "Restore factory customizations…");
      if (!button) return false;
      button.click();
      return true;
    })()`));
    await waitFor(() => prompts.length > count);
  }

  await clickReset();
  assert.deepEqual(prompts[0].buttons, ["Cancel", "Restore"]);
  assert.equal(prompts[0].defaultId, 0);
  assert.equal(prompts[0].cancelId, 0);
  assert.equal(fs.readFileSync(css, "utf8"), original);
  assert.deepEqual(fs.readdirSync(root).sort(), ["config", "data", "downloads"]);

  const failReload = process.argv.includes("--fail-reload");
  if (failReload) win.loadFile = async () => { throw new Error("Synthetic reload failure"); };
  response = 1;
  await clickReset();
  await waitFor(() => prompts.length === 3);
  const backup = path.join(root, fs.readdirSync(root).find(name => name.startsWith("config.reset-")));
  assert.equal(fs.readFileSync(path.join(backup, "style.css"), "utf8"), original);
  assert.equal(fs.readFileSync(css, "utf8"), fs.readFileSync(path.join(__dirname, "../defaults/style.css"), "utf8"));
  assert.ok(!(await run('document.querySelector("#user-style").textContent')).includes(original));
  assert.ok(prompts[2].message.includes(fs.realpathSync(backup)));
  assert.equal(prompts[2].type, failReload ? "warning" : "info");
  if (failReload) assert.match(prompts[2].message, /Restart Ownbrowse to load the defaults/);
  else assert.equal(require("node:url").fileURLToPath(win.webContents.getURL()), path.join(src, "shell", "index.html"));
  console.log(`Reset menu → preload → IPC: cancel and ${failReload ? "reload recovery" : "confirm and reload"} passed`);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
