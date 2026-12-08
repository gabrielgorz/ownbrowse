"""Exercise the shipped shell controls against a local CEF host and a synthetic bookmark library."""
import base64
import hashlib
import http.server
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import threading
from urllib.parse import unquote

DRIVER = r"""
(async () => {
  const $ = selector => document.querySelector(selector);
  const wait = async (check, step) => {
    for (let i = 0; i < 100; i++) {
      const result = await check();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw Error(step + " (" + $("#favorites-status").textContent + ")");
  };
  const editorFor = primary => primary.closest("li").querySelector(":scope > .favorite-editor");
  const openEditor = async primary => {
    const editor = editorFor(primary);
    editor.querySelector("summary").click();
    await wait(() => editor.open && editor.querySelector("form"), "editor");
    return editor;
  };
  const folder = () => $(".favorite-folder");
  const page = () => $(".favorite-entry[title='127.0.0.1']");
  await wait(() => $("#tabs-sidebar > #pinned-tabs + #favorites + #favorites-panel:not([hidden]) + #tabs") && page(), "default Arc placement");
  if ($("#favorites").getAttribute("aria-expanded") !== "true" || folder().open) throw Error("initial disclosure");
  if (page().querySelector("canvas")) throw Error("favicon present before navigating");
  const req = (action, payload = {}) => window.ownbrowse.request(action, payload);
  const icon = url => req("favorite_icon", {url});
  await req("new_private_tab");
  await req("navigate", {url: BASE + "/private"});
  await wait(() => $("#address").value === BASE + "/private", "private navigation");
  if (await icon(BASE + "/article") !== null) throw Error("private cache lookup");
  const normal = (await req("state")).spaces.find(space => !space.private);
  await req("switch_space", {space: normal.id});
  await req("navigate", {url: OTHER + "/unfavorited"});
  await wait(() => $("#address").value === OTHER + "/unfavorited", "unfavorited navigation");
  if (await icon(OTHER + "/unfavorited") !== null) throw Error("unfavorited cache lookup");
  if (await icon(BASE + "/article") !== null) throw Error("private visit created cache");
  if ($(".favorite-entry[title='Fallback'] .favorite-glyph").textContent !== "L") throw Error("domain initial");
  page().click();
  await wait(() => $("#address").value === BASE + "/article", "navigation");
  await wait(async () => (await icon(BASE + "/article"))?.startsWith("data:image/png;base64,"), "native favicon cache");
  $("#favorites").click();
  $("#favorites").click();
  await wait(() => page()?.querySelector("canvas")?.getContext("2d").getImageData(16,16,1,1).data[3], "decoded favicon after reopening");
  $("#pin-tab").click();
  await wait(() => $("#pinned-tabs button[aria-pressed=true]"), "pinned group");
  folder().querySelector("summary").click();
  const editFolder = await openEditor(folder().firstElementChild);
  editFolder.querySelector("input").value = "Renamed";
  editFolder.querySelector("form").requestSubmit();
  await wait(() => folder().open && folder().firstElementChild.title === "Renamed", "folder rename");
  const transfer = new DataTransfer();
  const drag = (target, type, y = 0) => target.dispatchEvent(new DragEvent(type, {
    dataTransfer: transfer, clientY: y, bubbles: true, cancelable: true,
  }));
  drag(page(), "dragstart");
  if ($("#favorite-root-drop").hidden) throw Error("drag source");
  const target = folder().firstElementChild, bounds = target.getBoundingClientRect();
  drag(target, "dragover", bounds.top + bounds.height / 2);
  if (target.dataset.drop !== "into") throw Error("drag target");
  drag(target, "drop", bounds.top + bounds.height / 2);
  await wait(() => folder().contains(page()) && document.activeElement === editorFor(page()).firstElementChild, "move into folder");
  let edit = await openEditor(page());
  edit.querySelector("form select").value = "note";
  edit.querySelector("form").requestSubmit();
  await wait(() => page()?.querySelector("[data-icon=note]"), "change icon and preserve automatic title");
  edit = await openEditor(page());
  const destination = edit.querySelector(":scope > select");
  destination.value = "";
  destination.dispatchEvent(new Event("change"));
  edit.querySelector(":scope > button").click();
  await wait(() => page() && !folder().contains(page()), "keyboard move to root");
  $("#favorites-panel").dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}));
  if (!$("#favorites-panel").hidden || document.activeElement !== $("#favorites")) throw Error("Escape/focus");
  $("#favorites").click();
  await wait(() => !$("#favorites-panel").hidden && page(), "reopen");
  await window.ownbrowse.request("navigate", {url:BASE + "/passed"});
})().catch(e => window.ownbrowse.request("navigate", {url:BASE + "/error/" + encodeURIComponent(e.message)}));
"""


def run(app):
    result = []
    finished = threading.Event()
    hits = []
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOo9V/5HwAFNwJ1787YfwAAAABJRU5ErkJggg==")

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            if self.path.endswith(".png"):
                self.send_header("Content-Type", "image/png")
                self.end_headers()
                self.wfile.write(png)
                return
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<title>Fixture</title>")
            if self.path in ("/article", "/private", "/unfavorited"):
                self.wfile.write(f'<link rel="icon" type="image/png" href="{self.path}.png">'.encode())
            if self.path == "/passed" or self.path.startswith("/error/"):
                result.append(unquote(self.path))
                finished.set()

        def log_message(self, *args):
            pass

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server, tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        home, ui, data = (root / name for name in ("home", "ui", "cef"))
        for directory in (home, ui, data):
            directory.mkdir(mode=0o700)
        base = f"http://127.0.0.1:{server.server_port}"
        (data / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        library = data / "favorites-imported.json"
        library.write_text(json.dumps({"format": "ownbrowse-cef-favorites-v1",
            "folders": [{"id": "f1", "name": "Folder", "parent": ""}],
            "items": [{"url": base + "/article", "title": base + "/article", "t": 1},
                      {"url": "https://library.test/other", "title": "Fallback", "t": 2}]}))
        other = base.replace("127.0.0.1", "localhost")
        source = app / "Contents/Resources/ui"
        html = (source / "index.html").read_text().replace("</head>", '<script defer src="fixture.js"></script></head>')
        (ui / "index.html").write_text(html)
        for name in ("shell.js", "style.css", "customization.js"):
            shutil.copy(source / name, ui / name)
        (ui / "fixture.js").write_text("const BASE = " + json.dumps(base) + ", OTHER = " + json.dumps(other) + ";\n" + DRIVER)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = dict(PATH=os.defpath, HOME=str(home), TMPDIR=tmp, OWNBROWSE_CEF_DATA_DIR=str(data), OWNBROWSE_CEF_UI_DIR=str(ui))
        executable = plistlib.loads((app / "Contents/Info.plist").read_bytes())["CFBundleExecutable"]
        with (root / "host.log").open("w+") as log:
            proc = subprocess.Popen([app / "Contents/MacOS" / executable], env=env, stdout=log, stderr=log)
            try:
                finished.wait(30)
                assert result == ["/passed"], (result, hits, (root / "host.log").read_text(errors="replace")[-1500:])
                assert {"/article.png", "/private.png", "/unfavorited.png"}.issubset(hits), hits
                cache = data / f"favicon-{hashlib.sha256(base.encode()).hexdigest()}.png"
                assert list(data.glob("favicon-*.png")) == [cache]
                assert cache.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
                saved = json.loads(library.read_text())
                item = next(item for item in saved["items"] if item["url"] == base + "/article")
                assert item["title"] == item["url"] and not item.get("customTitle") and item["icon"] == "note"
                assert not item.get("folder") and saved["folders"][0]["name"] == "Renamed"
            finally:
                server.shutdown()
                if proc.poll() is None:
                    quit_app = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
                    try:
                        subprocess.run(["osascript", "-l", "JavaScript", "-e", quit_app], timeout=4, check=True)
                        proc.wait(timeout=6)
                    finally:
                        if proc.poll() is None:
                            proc.kill()
                            proc.wait()
                assert proc.returncode == 0, proc.returncode
    print("PASS: native page favicon, PNG cache and canvas after reopen, private and unfavorited isolation, Arc controls and persistence")


if __name__ == "__main__":
    if sys.platform != "darwin" or len(sys.argv) != 2:
        sys.exit("Usage on macOS: python3 macos-favorites-ui.py /path/to/ownbrowse-cef.app")
    run(Path(sys.argv[1]).resolve(strict=True))
