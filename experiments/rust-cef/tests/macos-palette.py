"""Run Cmd+L/T and Escape with a localhost content view focused. Requires macOS Accessibility for System Events."""
from macos_bundle import app_executable
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import unquote

PAGE = """<title>Fixture page</title><input id="draft" autofocus><script>
setTimeout(() => fetch('/ready'), 500);
document.addEventListener('click', () => { draft.focus(); fetch('/focused'); });
document.addEventListener('keydown', event => {
  if (event.key === 'q' && document.activeElement === draft) fetch('/focused');
  if (event.metaKey && ['l','t'].includes(event.key)) { event.preventDefault(); fetch('/site-shortcut'); }
  if (event.key === 'z' && document.activeElement === draft) fetch('/restored');
});
</script>"""

DRIVER = r"""
(async () => {
  const el = id => document.getElementById(id);
  const wait = async (step, check) => {
    for (let n = 0; n < 500; n++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw Error(step);
  };
  await wait("shell ready", () => !el("palette-button").disabled);
  const dialog = el("palette"), input = el("palette-input");
  const prefs = await ownbrowse.request("preferences");
  await ownbrowse.request("navigate", {url: BASE + "/site"});
  await wait("Cmd+L from the site", () => dialog.open && document.activeElement === input && input.value === BASE + "/site");
  await ownbrowse.request("set_preferences", {...prefs, theme:"light"});
  await wait("Escape", () => !dialog.open);
  await wait("Cmd+T from the site", () => dialog.open && document.activeElement === input && input.value === "");
  input.value = "Needle";
  input.dispatchEvent(new Event("input"));
  const options = () => [...el("palette-list").children];
  await wait("bookmark and history in new-tab mode", () =>
    options().some(row => row.firstChild.textContent === "Needle bookmark") &&
    options().some(row => row.firstChild.textContent === "Needle history"));
  const index = options().findIndex(row => row.firstChild.textContent === "Needle bookmark");
  for (let i = 0; i < index; i++) input.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowDown", bubbles:true}));
  input.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true}));
  await wait("explicit selection opened a new tab", () => !dialog.open && el("address").value === BASE + "/chosen");
  const result = await ownbrowse.request("state");
  if (!result.urls.includes(BASE + "/site") || result.urls[result.tab] !== BASE + "/chosen") throw Error("wrong target tab");
  await ownbrowse.request("navigate", {url:BASE + "/passed"});
})().catch(e => ownbrowse.request("navigate", {url:BASE + "/error/" + encodeURIComponent(e.message)}));
"""

CLICK = r"""
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <unistd.h>
int main(int argc, char **argv) {
    pid_t pid = atoi(argv[1]);
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    [app activateWithOptions:NSApplicationActivateIgnoringOtherApps];
    for (int attempt = 0; attempt < 30; attempt++) {
        usleep(100000);
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        for (NSDictionary *window in windows) {
            if ([window[(id)kCGWindowLayer] intValue] != 0) continue;
            if ([window[(id)kCGWindowOwnerPID] intValue] != pid) continue;
            CGRect r;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(id)kCGWindowBounds], &r) || r.size.width < 320) continue;
            CGPoint p = CGPointMake(r.origin.x + r.size.width * .75, r.origin.y + r.size.height * .55);
            NSInteger number = [window[(id)kCGWindowNumber] integerValue];
            NSPoint location = NSMakePoint(r.size.width * .75, r.size.height * .45);
            NSEventType types[] = {NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp};
            for (int i = 0; i < 2; i++) {
                NSEvent *event = [NSEvent mouseEventWithType:types[i] location:location modifierFlags:0
                    timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:number context:nil
                    eventNumber:i + 1 clickCount:1 pressure:i ? 0.0 : 1.0];
                CGEventRef cg = event.CGEvent;
                CGEventSetLocation(cg, p);
                CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointer, number);
                CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, number);
                CGEventPostToPid(pid, cg);
                usleep(60000);
            }
            return 0;
        }
    }
    fprintf(stderr, "The fixture does not own the front window.\n");
    return 1;
}
"""
KEYS = """
on run argv
  set fixturePid to (item 1 of argv) as integer
  set stepName to item 2 of argv
  tell application "System Events"
    tell (first application process whose unix id is fixturePid)
      set frontmost to true
      if not frontmost then error "Fixture window unavailable"
      if stepName is "probe" then
        keystroke "q"
      else if stepName is "address" then
        keystroke "l" using command down
      else if stepName is "custom-address" then
        keystroke "k" using command down
      else if stepName is "custom-new" then
        keystroke "j" using command down
      else if stepName is "custom-sidebar" then
        keystroke "b" using {command down, shift down}
      else if stepName is "escape" then
        key code 53
        delay 0.3
        keystroke "z"
      else if stepName is "new" then
        keystroke "t" using command down
      end if
    end tell
  end tell
end run
"""


def run(app, remapped=False):
    hits = []

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(unquote(self.path))
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(PAGE.encode())

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-palette-fixture-") as tmp, http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        root = Path(tmp).resolve()
        home, data, ui = (root / name for name in ("home", "data", "ui"))
        for folder in (home, data, ui):
            folder.mkdir(mode=0o700)
        if remapped:
            config = data / "agent/cef-config"
            config.mkdir(parents=True, mode=0o700)
            (config / "keys.json").write_text(json.dumps({
                "CmdOrCtrl+K": "palette-address", "CmdOrCtrl+J": "palette-new-tab",
                "CmdOrCtrl+Shift+B": "toggle-sidebar",
            }))
        base = f"http://127.0.0.1:{server.server_port}"
        (data / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        (data / "favorites-imported.json").write_text(json.dumps({"format":"ownbrowse-cef-favorites-v1", "folders":[],
            "items":[{"title":"Needle bookmark", "url":base + "/chosen", "t":1}]}))
        (data / "history.json").write_text(json.dumps({"format":"ownbrowse-cef-history-v1",
            "visits":[{"title":"Needle history", "url":base + "/old", "t":2}]}))
        source = app / "Contents/Resources/ui"
        for name in ("shell.js", "style.css", "customization.js"):
            shutil.copy2(source / name, ui / name)
        (ui / "index.html").write_text((source / "index.html").read_text().replace("</head>", '<script defer src="fixture.js"></script></head>'))
        (ui / "fixture.js").write_text("const BASE = " + json.dumps(base) + ";\n" + DRIVER)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = dict(PATH=os.defpath, HOME=str(home), TMPDIR=tmp, OWNBROWSE_CEF_DATA_DIR=str(data), OWNBROWSE_CEF_UI_DIR=str(ui))
        click = root / "click-fixture"
        subprocess.run(["clang", "-Wno-deprecated-declarations", "-fobjc-arc", "-x", "objective-c", "-framework", "AppKit",
            "-framework", "CoreGraphics", "-", "-o", click], input=CLICK, text=True, check=True)
        with (root / "host.log").open("w+") as log:
            proc = subprocess.Popen([app_executable(app)], env=env, stdout=log, stderr=log)
            def wait(step, check):
                for _ in range(150):
                    if check():
                        return
                    if proc.poll() is not None or any(path.startswith("/error/") for path in hits):
                        break
                    time.sleep(.06)
                raise AssertionError((step, hits, (root / "host.log").read_text(errors="replace")[-1200:]))

            def key(step):
                subprocess.run(["osascript", "-e", KEYS, str(proc.pid), step], check=True, timeout=8)
            try:
                wait("fixture navigation", lambda: "/ready" in hits)
                key("probe")
                if "/focused" not in hits:
                    subprocess.run([click, str(proc.pid)], check=True, timeout=6)
                wait("site focus", lambda: "/focused" in hits)
                if remapped:
                    key("address")
                    wait("old binding reaches site", lambda: "/site-shortcut" in hits)
                key("custom-address" if remapped else "address")
                prefs = data / "preferences.json"
                wait("Cmd+L opened the palette", lambda: prefs.exists() and json.loads(prefs.read_text())["theme"] == "light")
                if remapped:
                    key("custom-sidebar")
                    wait("remapped sidebar from shell", lambda: json.loads(prefs.read_text()).get("sidebar_collapsed") is True)
                key("escape")
                wait("Escape restored the page input", lambda: "/restored" in hits)
                if remapped:
                    key("custom-sidebar")
                    wait("same remap from site", lambda: json.loads(prefs.read_text()).get("sidebar_collapsed") is False)
                key("custom-new" if remapped else "new")
                wait("Cmd+T and choosing a bookmark", lambda: "/passed" in hits)
                assert hits.count("/site-shortcut") == int(remapped) and "/chosen" in hits, hits
            finally:
                server.shutdown()
                if proc.poll() is None:
                    quit_app = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
                    try:
                        subprocess.run(["osascript", "-l", "JavaScript", "-e", quit_app], check=True, timeout=4)
                        proc.wait(timeout=6)
                    finally:
                        if proc.poll() is None:
                            proc.kill()
                            proc.wait()
    if remapped:
        print("PASS: keys.json remaps native shortcuts on site and shell, releases old binding and restores site focus")
        return
    print("PASS: site-focused Cmd+L and Cmd+T, Escape returns to the page input, local suggestions and new-tab selection")


if __name__ == "__main__":
    if sys.platform != "darwin" or sys.argv[2:] not in ([], ["--remapped"]) or len(sys.argv) < 2:
        sys.exit("Usage on macOS: python3 macos-palette.py /path/to/ownbrowse-cef.app [--remapped]")
    run(Path(sys.argv[1]).resolve(strict=True), bool(sys.argv[2:]))
