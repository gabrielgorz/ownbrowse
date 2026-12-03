// The welcome page's only bridge: ask for one action from a fixed list, or change one of the few preferences in WELCOME.SETTINGS.
// The main process checks both again, and who is asking.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("welcome", { run: action => ipcRenderer.send("welcome-action", String(action)), set: (key, value) => ipcRenderer.invoke("welcome-setting", String(key), String(value)) });
