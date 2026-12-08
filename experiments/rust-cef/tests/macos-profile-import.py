"""Exercise Welcome and the Electron profile import with a temporary HOME and loopback URLs."""
import hashlib
import hmac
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
  const $ = id => document.getElementById(id);
  const ask = (action,payload={}) => window.ownbrowse.request(action,payload);
  const wait = async (f,step) => {
    for (let n=0; n<140; n++) { if (await f()) return; await new Promise(r=>setTimeout(r,50)); }
    const state=await ask("state");
    throw Error(step+" "+JSON.stringify({fullscreen:state.mac_fullscreen,buttons:state.mac_buttons_visible,
      dataset:{...document.documentElement.dataset},inset:getComputedStyle(document.querySelector(".toolbar")).paddingInlineStart,
      status:$("favorites-status").textContent}));
  };
  await wait(()=>!$("welcome-actions").hidden && !$("settings").disabled, "Welcome");
  const inset = () => getComputedStyle(document.querySelector(".toolbar")).paddingInlineStart;
  await wait(async () => (await ask("state")).mac_buttons_visible === true && inset()==="74px","normal native buttons");
  $("sidebar-toggle").click();
  await wait(async () => (await ask("state")).mac_buttons_visible === false && inset()==="0px","collapsed native buttons");
  $("sidebar-edge").dispatchEvent(new Event("pointerenter"));
  await wait(async () => (await ask("state")).mac_buttons_visible === true && inset()==="74px","peek native buttons");
  $("sidebar-toggle").click();
  await wait(() => !$("sidebar-toggle").disabled, "restore sidebar");
  const documentStart=performance.timeOrigin;
  for (let cycle=0;cycle<2;cycle++) {
    $("mac-fullscreen").click();
    await wait(async () => (await ask("state")).mac_fullscreen && inset()==="0px", "enter native fullscreen "+cycle);
    $("mac-fullscreen").click();
    await wait(async () => !(await ask("state")).mac_fullscreen && inset()==="74px", "leave native fullscreen "+cycle);
  }
  if (documentStart!==performance.timeOrigin) throw Error("shell document reloaded");
  $("welcome-guides").click();
  $("help-problem").click();
  await wait(()=>!$("issue-review").hidden,"issue preview");
  if (!$("issue-body").textContent.startsWith("Ownbrowse version:")) throw Error("report body");
  $("issue-cancel").click();
  await ask("security_save",{require_approval:true});
  $("welcome-restore").click();
  await wait(()=>$("import-profile").options.length===2, "discover previous version");
  if (!$("import-read").disabled) throw Error("profile chosen automatically");
  $("import-profile").value=$("import-profile").options[1].value;
  $("import-profile").dispatchEvent(new Event("change"));
  $("import-read").click();
  await wait(()=>!$("import-confirm").disabled && !$("import-options").hidden, "review");
  for (const category of ["bookmarks","spaces","preferences","notes","keys","history"]) {
    if (!$("import-"+category).checked) throw Error("missing "+category+" "+$("import-detail").textContent);
  }
  for (const text of ["tab_layout = arc","theme = light","sidebar_collapsed = false","Approval mode: automatic","--import-fixture"]) {
    if (!$("import-detail").textContent.includes(text)) throw Error("missing review "+text);
  }
  if (!(await ask("security_read")).require_approval) throw Error("policy changed before consent");
  if ((await ask("state")).spaces.some(s=>s.name==="Research")) throw Error("space written before consent");
  if ($("import-detail").textContent.includes("fixture-secret")) throw Error("query leaked");
  $("import-confirm").click();
  await wait(()=>$("import-preview").hidden, "apply");
  const saved=await ask("sessions");
  const space=saved.spaces.find(s=>s.name==="Research");
  if (!space || space.id!==42 || space.pinnedTabs[0].title!=="Pin" || space.tabs[0].title!=="Open") throw Error("space snapshot");
  if ((await ask("security_read")).require_approval) throw Error("authenticated preference not applied");
  if ((await ask("preferences")).theme!=="light") throw Error("theme");
  if ((await ask("favorites")).items[0].icon!=="star") throw Error("favorite metadata");
  if ((await ask("notes_list",{query:"fixture note"})).length!==1) throw Error("note");
  if ($("import-resume").hidden) throw Error("resume unavailable");
  $("import-resume").click();
  await wait(async () => (await ask("state")).active_space === 42, "resume imported space");
  await ask("navigate",{url:BASE+"/pass"});
})().catch(e=>window.ownbrowse.request("navigate",{url:BASE+"/fail/"+encodeURIComponent(e.message)}));
"""

def run(app):
    with (app / "Contents/Info.plist").open("rb") as stream:
        binary = app / "Contents/MacOS" / plistlib.load(stream)["CFBundleExecutable"]
    finished = threading.Event()
    hits = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"<title>Import fixture</title>")
            hits.append(unquote(self.path))
            if self.path == "/pass" or self.path.startswith("/fail/"):
                finished.set()
        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-profile-import-") as tmp, http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        root = Path(tmp).resolve()
        base = f"http://127.0.0.1:{server.server_port}"
        home, data, ui = (root / name for name in ("home","cef","ui"))
        source = home / "Library/Application Support/Ownbrowse"
        config = home / ".config/ownbrowse"
        for directory in (source / "notes", config, data):
            directory.mkdir(mode=0o700, parents=True)
        (source / "bookmarks.json").write_text(json.dumps({"version":2,"folders":[{"id":"f9","name":"Work","parent":""}],"items":[{"url":base+"/saved","title":"Saved","folder":"f9","icon":"star","t":1700000000000}]}))
        (source / "state.json").write_text(json.dumps({"version":2,"activeSpace":42,"spaces":[{"id":42,"name":"Research","color":"#654321","pinnedTabs":[{"url":base+"/pin?fixture-secret","title":"Pin"}],"tabs":[{"url":base+"/open","title":"Open","active":True}]}]}))
        (source / "history.jsonl").write_text(json.dumps({"url":base+"/visit","title":"Visit","t":1700000000000})+"\n")
        (source / "notes/20261207-123456-note.md").write_text("fixture note\n")
        (config / "settings.json").write_text('{"theme":"light","tab_layout":"arc","spellcheck":false}')
        (config / "style.css").write_text(":root { --import-fixture: 1; }")
        (source / "ui.json").write_text('{"sidebarCollapsed":false}')
        key=bytes(range(32))
        tag=hmac.new(key,b'{"requireApproval":false,"version":1}',hashlib.sha256).hexdigest()
        (source / "seal-key").write_text(key.hex())
        (source / "security.json").write_text(json.dumps({"version":1,"requireApproval":False,"sealValue":tag}))
        (config / "keys.json").write_text('{"Alt+H":"history-page"}')
        (data / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        (data / "preferences.json").write_text('{"password_manager":false,"check_updates":false}')
        originals = {p:p.read_bytes() for folder in (source,config) for p in folder.rglob("*") if p.is_file()}
        shutil.copytree(app / "Contents/Resources/ui",ui)
        index = ui / "index.html"
        index.write_text(index.read_text().replace("</head>",'<script defer src="fixture.js"></script></head>'))
        (ui / "fixture.js").write_text("const BASE="+json.dumps(base)+";\n"+DRIVER)
        env = dict(PATH=os.defpath,HOME=str(home),TMPDIR=tmp,OWNBROWSE_CEF_UI_DIR=str(ui),OWNBROWSE_CEF_DATA_DIR=str(data),OWNBROWSE_CEF_IMPORT_FIXTURES=str(home))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with (root / "host.log").open("w+") as log:
            proc = subprocess.Popen([binary],env=env,stdout=log,stderr=log)
            try:
                assert finished.wait(55) and "/pass" in hits, (hits,(root/"host.log").read_text(errors="replace")[-1800:])
                assert not any(hit.startswith(("/pin","/saved","/visit")) for hit in hits), hits
                assert all(p.read_bytes()==raw for p,raw in originals.items())
                persisted=json.loads((data/"spaces/session-v1.json").read_text())
                assert any(s["id"]==42 and s["name"]=="Research" for s in persisted["spaces"])
                assert (data/"agent/cef-config/style.css").read_text()==(config/"style.css").read_text()
                assert (data/"security-key").read_bytes()!=key
                assert json.loads((data/"agent/cef-config/keys.json").read_text())["Alt+H"]=="history-page"
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
                server.shutdown()
    print("PASS native window buttons, two fullscreen cycles, signed preferences, stylesheet, Welcome, local issue preview/cancel, explicit Electron profile, categories, durable source-preserving import")

if __name__ == "__main__":
    if sys.platform!="darwin" or len(sys.argv)!=2:
        sys.exit("Usage on macOS: python3 macos-profile-import.py /path/to/app")
    run(Path(sys.argv[1]).resolve(strict=True))
