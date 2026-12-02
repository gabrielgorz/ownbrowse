// The only bridge between the interface and the main process. The interface only sees these functions, never Node.
const { contextBridge, ipcRenderer } = require("electron");
const listen = (channel, fn) => ipcRenderer.on(channel, (_e, ...data) => fn(...data));
contextBridge.exposeInMainWorld("nav", {
  ready: () => ipcRenderer.invoke("ready"),
  area: r => ipcRenderer.send("area", { x: r.x, y: r.y, width: r.width, height: r.height }),
  newTab: u => ipcRenderer.send("new-tab", u), closeTabAction: id => ipcRenderer.send("close-tab", id), selectTab: id => ipcRenderer.send("select-tab", id),
  pin: id => ipcRenderer.send("pin", id), selectSpace: id => ipcRenderer.send("space-select", id), newSpace: name => ipcRenderer.send("space-create", name),
  history: q => ipcRenderer.invoke("history", q), clearHistory: () => ipcRenderer.send("history-clear"),
  showDownload: id => ipcRenderer.send("download-show", id), cancelDownload: id => ipcRenderer.send("download-cancel", id),
  findInPageAction: (text, direction) => ipcRenderer.send("find-page", text, direction), findInPageEnd: () => ipcRenderer.send("find-page-end"),
  split: id => ipcRenderer.send("split", id), exitSplitView: () => ipcRenderer.send("exit-split"),
  answerPermission: (id, allow, remember) => ipcRenderer.send("permission-answer", id, allow, remember), sitePermissions: () => ipcRenderer.invoke("permissions-site"), revokePermissions: () => ipcRenderer.send("permission-revoke"),
  reorderTab: (id, targetId, pin) => ipcRenderer.send("reorder-tab", id, targetId, pin),
  bookmarks: q => ipcRenderer.invoke("bookmarks", q), bookmarkPage: () => ipcRenderer.send("bookmark-toggle"),
  installPlugin: origin => ipcRenderer.invoke("plugin-install", origin), decidePlugin: (id, accept) => ipcRenderer.invoke("plugin-decide", id, accept), listPlugins: () => ipcRenderer.invoke("plugin-list"),
  pluginAction: (id, name) => ipcRenderer.invoke("plugin-action", id, name), listPluginPanels: () => ipcRenderer.invoke("plugin-panels"), openPluginPanel: (plugin, panel) => ipcRenderer.invoke("plugin-open-panel", plugin, panel), pluginCommands: () => ipcRenderer.invoke("plugin-commands"), runCommand: (plugin, command) => ipcRenderer.invoke("plugin-run-command", plugin, command),
  importDiscover: () => ipcRenderer.invoke("import-discover"), importRead: target => ipcRenderer.invoke("import-read", target), importApply: (id, choice) => ipcRenderer.invoke("import-apply", id, choice), importDiscard: id => ipcRenderer.send("import-discard", id),
  agentState: () => ipcRenderer.invoke("agent-state"), agentPrepare: () => ipcRenderer.invoke("agent-prepare"), agentApprove: id => ipcRenderer.invoke("agent-approve", id),
  agentAsk: text => ipcRenderer.invoke("agent-ask", text), agentCancel: () => ipcRenderer.invoke("agent-cancel"), agentUndo: id => ipcRenderer.invoke("agent-undo", id),
  securityRead: () => ipcRenderer.invoke("security-read"), securitySave: v => ipcRenderer.invoke("security-save", v), boostsToggle: (name, isOn) => ipcRenderer.invoke("boosts-toggle", name, isOn), terminalOpenDirect: key => ipcRenderer.invoke("terminal-open-direct", key),
  boostsGetList: () => ipcRenderer.invoke("boosts-list"), boostsPrepare: name => ipcRenderer.invoke("boosts-prepare", name), boostsApprove: id => ipcRenderer.invoke("boosts-approve", id), boostsRevoke: id => ipcRenderer.invoke("boosts-revoke", id),
  notesListState: () => ipcRenderer.invoke("notes-list"), notesCreate: (text, page) => ipcRenderer.invoke("notes-create", text, page), notesRemove: name => ipcRenderer.invoke("notes-remove", name),
  archiveList: () => ipcRenderer.invoke("archive-list"), archiveReopen: (url, at) => ipcRenderer.invoke("archive-reopen", url, at), archiveClear: () => ipcRenderer.invoke("archive-clear"),
  terminalList: () => ipcRenderer.invoke("terminal-list"), terminalPrepare: key => ipcRenderer.invoke("terminal-prepare", key), terminalApprove: id => ipcRenderer.invoke("terminal-approve", id),
  terminalOpen: profileId => ipcRenderer.invoke("terminal-open", profileId), terminalRevoke: profileId => ipcRenderer.invoke("terminal-revoke", profileId),
  open: (input, mode) => ipcRenderer.send("open", input, mode), palette: isOpen => ipcRenderer.send("palette", isOpen), action: n => ipcRenderer.send("action", n),
  onTabsChanged: fn => listen("tabs", fn), onConfigChanged: fn => listen("config", fn), onOpenPalette: fn => listen("palette", fn), onOpenSettings: fn => listen("settings-open", fn), onToggleSidebar: fn => listen("sidebar-toggle", fn), onDownloadsChanged: fn => listen("downloads", fn), onOpenSearch: fn => listen("find-open", fn), onPermissionRequest: fn => listen("permission-request", fn), onPluginMessage: fn => listen("plugin-message", fn), onSearchResult: fn => listen("find-result", fn),
});
