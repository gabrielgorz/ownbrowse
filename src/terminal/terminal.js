// The terminal screen (xterm.js). Everything the program writes is UNTRUSTED DATA: xterm only draws it. We do not load the links addon nor the
// clipboard addon, so a program cannot open addresses nor write to your clipboard through escape sequences (OSC 8, OSC 52),
// and the title the program asks for is not used anywhere (there is no way to pass itself off as something else in the sidebar).
const screen = new Terminal({   // (it cannot be called "term": the preload bridge already creates the global window.term)
  fontFamily: 'ui-monospace, Menlo, "SF Mono", Consolas, "Liberation Mono", monospace', fontSize: 13, cursorBlink: true, scrollback: 5000, macOptionIsMeta: true, allowProposedApi: false,
  theme: { background: "#14141a", foreground: "#e6e6ee", cursor: "#e6e6ee", selectionBackground: "#3b3b52" },
});
const fit = new FitAddon.FitAddon();
// Ignore program-supplied hyperlinks and clipboard operations, including built-in OSC 8 handling.
for (const osc of [8, 52]) screen.parser.registerOscHandler(osc, () => true);
screen.loadAddon(fit);
screen.open(document.getElementById("t"));
const adjust = () => { try { fit.fit(); } catch { /* no size yet */ } };
screen.onData(d => window.term.input(d));
screen.onResize(({ cols, rows }) => window.term.size(cols, rows));
window.term.onData(d => screen.write(d));
window.term.onExit(c => screen.write(`\r\n\x1b[2m[the process ended${c === null || c === undefined ? "" : " with code " + c}. Close the tab.]\x1b[0m\r\n`));
new ResizeObserver(adjust).observe(document.body);
window.term.ready().then(r => {
  document.title = r.title;
  if (r.buffer) {
    // Replaying an old device query must not send a second answer to the PTY.
    screen.options.disableStdin = true;
    screen.write(r.buffer, () => { screen.options.disableStdin = false; });
  }
  if (r.exited !== null && r.exited !== undefined) screen.write(`\r\n\x1b[2m[the process had already ended with code ${r.exited}]\x1b[0m\r\n`);
  adjust();
  window.term.size(screen.cols, screen.rows);
  screen.focus();
});
// Only for the selftest to check what is on screen (screen text, no styling). It gives access to nothing the page does not already have.
window.__text = () => { const b = screen.buffer.active; let s = ""; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? "") + "\n"; return s; };
