// The welcome page's only bridge: ask for one action from a fixed list. The main process checks the list again and who is asking.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("welcome", { run: action => ipcRenderer.send("welcome-action", String(action)) });
