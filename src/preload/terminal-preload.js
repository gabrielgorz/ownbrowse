// Preload of the terminal page: the ONLY bridge between xterm (a local page, no network) and the pty the main process keeps.
// The page only sees ITS OWN terminal: main identifies the caller by its webContents and ignores any other.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("term", {
  ready: () => ipcRenderer.invoke("terminal-ready"),                       // { title, buffer, exited }
  input: payload => ipcRenderer.send("terminal-input", String(payload)),     // what the person typed
  size: (columns, lines) => ipcRenderer.send("terminal-size", Number(columns), Number(lines)),
  onData: fn => ipcRenderer.on("terminal-data", (_e, d) => fn(String(d))),
  onExit: fn => ipcRenderer.on("terminal-exited", (_e, code) => fn(code)),
});
