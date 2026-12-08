"""Validate the packaged Notes panel and recoverable Markdown files in a synthetic CEF profile."""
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
  let approveArchive = false;
  window.confirm = () => approveArchive;
  const $ = id => document.getElementById(id);
  const request = (op, payload = {}) => window.ownbrowse.request(op, payload);
  const wait = async (check, step) => {
    for (let n = 0; n < 120; n++) {
      if (await check()) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw Error(step + " " + $("note-status").textContent);
  };
  const denied = async (op, payload) => {
    try { await request(op, payload); } catch { return; }
    throw Error("accepted " + op);
  };
  const rows = () => [...$("all-notes-list").querySelectorAll("button")];
  const search = q => {
    $("note-query").value = q;
    $("note-search").requestSubmit();
  };
  const type = text => {
    $("note-text").value = text;
    $("note-text").dispatchEvent(new Event("input"));
  };
  const save = async (text, page) => {
    $("note-new").click();
    type(text);
    $(page ? "note-page" : "note-save").click();
    await wait(() => !$("note-remove").hidden && !$("note-remove").disabled, "save " + text);
  };
  await wait(() => !$("page-tools").disabled, "shell");
  $("page-tools").click();
  $("all-notes").open = true;
  if (restart) {
    await wait(() => rows().length === 3, "reload library");
    search("LEGACY");
    await wait(() => !rows().length, "legacy note resurrected");
    search("inside the body");
    await wait(() => rows().length === 1, "edited general note missing");
    rows()[0].click();
    await wait(() => $("note-text").value.includes("inside the body"), "reopen editor");
  } else {
    await wait(() => rows().length === 1, "legacy conversion");
    if (!$("note-page").disabled) throw Error("attached page available on blank tab");
    await save("General draft", false);
    const html = "<i>literal</i>\ninside the body";
    type(html);
    $("note-save").click();
    await wait(() => rows().some(b => b.textContent === "<i>literal</i>") && !$("note-save").disabled, "edit");
    if ($("all-notes").querySelector("i")) throw Error("interpreted markup");
    const page = BASE + "/article";
    await request("navigate", {url: page});
    await wait(() => $("address").value === page, "active page");
    await denied("create_note", {name:"20261208-112233-fixture.md", url: BASE + "/other", text:"wrong page"});
    await save("First page note", true);
    await save("Second page note", true);
    search("ARTICLE");
    await wait(() => rows().length === 2, "find both notes on same page");
    search("LEGACY");
    await wait(() => rows().length === 1 && rows()[0].textContent.includes("Legacy"), "search legacy");
    rows()[0].click();
    await wait(() => $("note-text").value.includes("https://legacy.example.test/"), "preserve legacy URL");
    $("note-remove").click();
    if (rows().length !== 1 || $("note-remove").hidden) throw Error("canceled archive");
    approveArchive = true;
    $("note-remove").click();
    await wait(() => !rows().length && $("note-remove").hidden, "archive");
    search("inside the BODY");
    await wait(() => rows().length === 1, "case-insensitive body search");
    rows()[0].click();
    await wait(() => $("note-text").value === html, "plain-text editor");
    const [row] = await request("notes_list", {query:"inside the body"});
    const note = await request("note", {name:row.name});
    const normal = (await request("state")).active_space;
    await request("new_private_tab");
    await wait(() => $("all-notes").hidden && $("note-text").value === "" && !rows().length, "private UI");
    for (const [op, payload] of [
      ["notes_list", {}], ["note", {name: note.name}], ["create_note", {name:"20261208-112233-fixture.md",text:"private fixture"}],
      ["set_note", {...note, text:"private fixture"}], ["remove_note", {name:note.name,revision:note.revision}],
    ]) await denied(op, payload);
    await request("switch_space", {space:normal});
  }
  await request("navigate", {url:BASE+"/passed"});
})().catch(e => window.ownbrowse.request("navigate", {url:BASE+"/failed/"+encodeURIComponent(e.message)}));
"""


def run(app):
    with (app / "Contents/Info.plist").open("rb") as info:
        executable = app / "Contents/MacOS" / plistlib.load(info)["CFBundleExecutable"]
    finished, results, paths = threading.Event(), [], []

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            paths.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<title>Fixture article</title>")
            if self.path == "/passed" or self.path.startswith("/failed/"):
                results.append(unquote(self.path))
                finished.set()

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-notes-") as tmp, http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        root = Path(tmp).resolve()
        data, home, ui = (root / name for name in ("data", "home", "ui"))
        data.mkdir(mode=0o700)
        home.mkdir(mode=0o700)
        shutil.copytree(app / "Contents/Resources/ui", ui)
        index = ui / "index.html"
        index.write_text(index.read_text().replace("</head>", '<script defer src="fixture.js"></script></head>'))
        (data / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        legacy = data / "cef-page-notes-v1.json"
        original = json.dumps({"format":legacy.name, "items":[{"url":"https://legacy.example.test/", "text":"Legacy fixture"}]})
        legacy.write_text(original)
        base = f"http://127.0.0.1:{server.server_port}"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = dict(PATH=os.defpath, HOME=str(home), TMPDIR=tmp, OWNBROWSE_CEF_DATA_DIR=str(data), OWNBROWSE_CEF_UI_DIR=str(ui))
        try:
            for restart in (False, True):
                paths.clear()
                results.clear()
                finished.clear()
                (ui / "fixture.js").write_text(f"const BASE={json.dumps(base)}, restart={json.dumps(restart)};\n" + DRIVER)
                with (root / "host.log").open("w+") as log:
                    proc = subprocess.Popen([executable], env=env, stdout=log, stderr=log)
                    try:
                        assert finished.wait(40) and results == ["/passed"], (restart, paths, list((data / "notes").glob("*.md")), (root / "host.log").read_text(errors="replace")[-1600:])
                    finally:
                        if proc.poll() is None:
                            quit_app = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
                            try:
                                subprocess.run(["osascript", "-l", "JavaScript", "-e", quit_app], timeout=5, check=True)
                                proc.wait(timeout=8)
                            finally:
                                if proc.poll() is None:
                                    proc.kill()
                                    proc.wait()
                        assert proc.returncode == 0, proc.returncode
                folder = data / "notes"
                active = [p.read_text() for p in folder.glob("*.md")]
                archived = [p.read_text() for p in (folder / ".removed").glob("*.md")]
                assert len(active) == 3 and "<i>literal</i>\ninside the body\n" in active
                assert sum((base + "/article") in text for text in active) == 2
                assert archived == ["Legacy fixture\n\n---\nPage: https://legacy.example.test/\n"]
                assert legacy.read_text() == original
        finally:
            server.shutdown()
    print("PASS: general and same-page Markdown notes, literal edit, search, archive, legacy migration, private mode and restart")


if __name__ == "__main__":
    if sys.platform != "darwin" or len(sys.argv) != 2:
        sys.exit("Usage on macOS: python3 macos-notes.py /path/to/ownbrowse-cef.app")
    run(Path(sys.argv[1]).resolve(strict=True))
