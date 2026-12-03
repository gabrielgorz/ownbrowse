// The library pages' only bridge: call(verb, args) goes to main, which checks who asks and whether the verb is on that page's list; onChange fires when main says the data changed.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("library", { call: (verb, arg) => ipcRenderer.invoke("library-call", String(verb), arg), onChange: fn => ipcRenderer.on("library-changed", () => fn()) });
