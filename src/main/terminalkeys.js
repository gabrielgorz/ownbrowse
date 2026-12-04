// Match only new-tab actions. Other browser bindings must not steal terminal input.
function terminalTabAction(platform, keys, input) {
  if (platform !== "win32" || input.type !== "keyDown" || input.isComposing) return;
  const modifiers = [input.control && "ctrl", input.alt && "alt", input.shift && "shift", input.meta && "super"].filter(Boolean).sort().join("+");
  if (!modifiers) return;
  const aliases = { commandorcontrol: "ctrl", cmdorctrl: "ctrl", control: "ctrl", meta: "super" };
  // shortcut: match DOM key names and printable keys, expand if a remap needs Electron-only key names.
  const key = input.key.toLowerCase().replace(/^arrow/, "");
  if (key === "escape" && modifiers === "alt+ctrl+shift") return; // Keep the fixed emergency shortcut.
  for (const [accelerator, action] of Object.entries(keys || {})) {
    const parts = accelerator.toLowerCase().split("+");
    if (parts.pop() !== key || parts.map(part => aliases[part] || part).sort().join("+") !== modifiers) continue;
    return action === "new-tab" || action === "palette-new-tab" ? action : undefined;
  }
}

function dispatchTerminalTabKey(platform, keys, event, input, handlers) {
  const action = terminalTabAction(platform, keys, input);
  if (!action) return;
  event.preventDefault(); // Also prevents a native menu accelerator from handling the same event.
  if (!input.isAutoRepeat) handlers[action]();
}

module.exports = { terminalTabAction, dispatchTerminalTabKey };
