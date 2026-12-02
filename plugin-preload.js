// Preload of a plugin's ISOLATED context (a hidden page, sandboxed, no Node, no network). It is the plugin's only bridge: `window.plugin`.
// Each call goes to the main process, which checks that the plugin has the approved permission. The plugin is never the barrier.
const { contextBridge, ipcRenderer } = require("electron");
let handler = null;
ipcRenderer.on("plugin-run", (_e, id) => {
  Promise.resolve().then(() => handler && handler(String(id))).catch(e => ipcRenderer.send("plugin-error", String((e && e.message) || e).slice(0, 200)));
});
const call = (name, arg) => ipcRenderer.invoke("plugin-api", name, arg);
contextBridge.exposeInMainWorld("plugin", {
  onCommand: fn => { if (typeof fn === "function") handler = fn; },     // fn(idDoComando)
  message: text => call("message", String(text)),                       // shows a notice, always with the plugin's name in front
  tabs: {
    active: () => call("tabs.active"),                                        // { title, url }   (tabs.read)
    open: url => call("tabs.open", String(url)),                          // opens in a new tab  (tabs.control)
    navigate: url => call("tabs.navigate", String(url)),                      // takes the current tab  (tabs.control)
  },
});
