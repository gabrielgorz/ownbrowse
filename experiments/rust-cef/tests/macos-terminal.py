"""Exercise the packaged xterm and two scoped PTYs with a disposable app and home."""
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

WAIT = """
async function wait(test, label) {
  for (let i=0; i<100; i++) { if(await test()) return; await new Promise(r=>setTimeout(r,60)); }
  throw Error(label);
}
"""

# This probe is appended only to the disposable app copy, inside the real terminal frame.
SCREEN = r"""
addEventListener("message", async e => {
  if (e.source !== parent || e.origin !== "ownbrowse://shell" || !e.data?.test) return;
  const send = (test, detail) => parent.postMessage({test,detail}, e.origin);
  try {
    if (e.data.test === "replay") {
      await wait(()=>window.__text().includes("AFTER-INT"), "replay");
      return send("replayed");
    }
    const size = () => [screen.rows,screen.cols].join(" ");
    if (e.data.test === "narrow") {
      await wait(()=>size() !== e.data.initial,"fit did not resize");
      screen.paste("stty size\r");
      await wait(()=>window.__text().includes(size()),"PTY did not resize");
      return send("resized");
    }
    if (e.data.test !== "exercise") return;
    if (typeof ownbrowse !== "undefined" || typeof cefQuery !== "undefined") throw Error("privileged bridge exposed in terminal");
    await wait(()=>window.__text().replaceAll("\n","").includes("ARGS=<two words; literal>"),"argv did not arrive");
    await wait(()=>window.__text().replaceAll("\n","").includes("CWD=<"+e.data.cwd+">"),"working directory");
    screen.paste("printf '\\033[?1049h\\033[2J\\033[HSCREEN-%s' READY; sleep 30\r");
    await wait(()=>screen.buffer.active.type === "alternate" && window.__text().includes("SCREEN-READY"),"alternate screen");
    const key = {key:"c", code:"KeyC", keyCode:67, which:67, ctrlKey:true, bubbles:true};
    screen.textarea.dispatchEvent(new KeyboardEvent("keydown", key));
    screen.textarea.dispatchEvent(new KeyboardEvent("keyup", key));
    screen.paste("printf '\\033[?1049lAFTER-%s\\n' INT; stty size\r");
    await wait(()=>screen.buffer.active.type === "normal" && window.__text().includes("AFTER-INT") && window.__text().includes(size()),"Ctrl+C or initial size");
    send("sized",size());
  } catch(e) { send("error", e.message); }
});
"""
DRIVER = r"""
(async () => {
  const req = (action,args={}) => ownbrowse.request(action,args);
  const el = id => document.getElementById(id);
  const frame = () => el("terminal-output").firstChild;
  const marks = new Map();
  addEventListener("message", event => {
    if (event.source === frame()?.contentWindow && event.origin === "ownbrowse://terminal")
      marks.set(event.data?.test || event.data?.type, event.data?.detail);
  });
  const marked = key => wait(()=>{
    if(marks.has("error")) throw Error(marks.get("error"));
    return marks.has(key);
  },key);
  const probe = (test,fields={}) => frame().contentWindow.postMessage({test,...fields},"ownbrowse://terminal");
  const denied = async op => { try { await op; } catch { return; } throw Error("action was not denied"); };
  const space = (await req("state")).active_space;
  await wait(()=>!el("terminal").disabled,"availability");
  el("terminal").click();
  await wait(()=>[...el("terminal-profile").options].some(o=>o.text.includes("Fixture")),"catalog");
  const p = (await req("terminal_profiles")).find(p=>p.name === "Fixture");
  if (p.cwd !== CWD || p.args[0] !== "two words; literal" || p.approved) throw Error("initial profile");
  await denied(req("terminal_open",{space,profile:p.id}));
  el("terminal-profile").value = p.id;
  el("terminal-profile").dispatchEvent(new Event("change"));
  el("terminal-approve").click();
  await wait(()=>!el("terminal-open").disabled,"approval");
  el("terminal-open").click();
  await marked("ready");
  const first = (await req("terminal_state")).session;
  el("terminal-close").click();
  if (!el("terminal-confirm").open) throw Error("missing live close confirmation");
  el("terminal-keep").click();
  probe("exercise",{cwd:CWD});
  await marked("sized");
  el("terminal-panel").style.flexBasis="400px";
  probe("narrow",{initial:marks.get("sized")});
  await marked("resized");
  el("terminal").click();
  marks.clear();
  el("terminal").click();
  await marked("ready");
  probe("replay");
  await marked("replayed");
  const second = (await req("create_space",{name:"Terminal fixture",private:false})).active_space;
  if (space === second || (await req("terminal_state")).sessions.length) throw Error("space isolation");
  await denied(req("terminal_write",{session:first,text:"wrong space"}));
  const other = await req("terminal_open",{space:second,profile:p.id});
  await denied(req("delete_space",{space:second}));
  await req("new_private_tab");
  if ((await req("terminal_state")).available) throw Error("private exposure");
  await denied(req("terminal_resize",{session:other.session,cols:30,rows:30}));
  await req("switch_space",{space});
  if ((await req("terminal_state")).session !== first) throw Error("restored wrong PTY");
  await req("navigate",{url:BASE+"/change"});
  await wait(async()=> (await req("terminal_profiles")).some(x=>x.name==="Fixture" && x.installed && !x.approved && x.id!==p.id),"argv seal");
  await denied(req("terminal_open",{space,profile:p.id}));
  await req("terminal_write",{session:first,text:"exit 7\r"});
  await wait(async()=>{const s=await req("terminal_state");return !s.running && s.code === 7;},"exit status");
  await req("terminal_revoke",{space,profile:p.id});
  await req("switch_space",{space:second});
  if ((await req("terminal_state")).sessions.length) throw Error("revocation left child alive");
  await req("navigate",{url:BASE+"/passed"});
})().catch(e=>ownbrowse.request("navigate",{url:BASE+"/failed?error="+encodeURIComponent(e.message)}));
"""


def run(app):
    with tempfile.TemporaryDirectory(prefix="ob-term-") as temp:
        root = Path(temp).resolve()
        copy, home, data, ui = (root / p for p in ("Smoke.app", "home", "data", "ui"))
        home.mkdir()
        data.mkdir(mode=0o700)
        ui.mkdir()
        cwd = home / "two words"
        cwd.mkdir()
        program = home / "fixture.sh"
        program.write_text('#!/bin/sh\nprintf "ARGS=<%s>\\nCWD=<%s>\\n" "$1" "$PWD"\nexec /bin/sh -i\n')
        program.chmod(0o700)
        proposal = dict(name="Fixture", command=str(program), args=["two words; literal"], cwd="~/two words")
        config = data / "agent/cef-config/terminais.json"
        (data / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        config.parent.mkdir(parents=True, mode=0o700)
        config.write_text(json.dumps([proposal]))
        subprocess.run(["ditto", app, copy], check=True)
        resources = copy / "Contents/Resources"
        with (resources / "terminal-ui/terminal.js").open("a") as script:
            script.write(WAIT+SCREEN)
        subprocess.run(["codesign","--force","--sign","-",copy],check=True,stdout=subprocess.DEVNULL)
        for file in (resources / "ui").iterdir():
            if file.is_file():
                shutil.copy2(file, ui / file.name)
        html = ui / "index.html"
        html.write_text(html.read_text().replace("</head>",'<script defer src="fixture.js"></script></head>'))
        done, result = threading.Event(), []
        class Server(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                path = urlsplit(self.path)
                if path.path == "/change":
                    config.write_text(json.dumps([{**proposal,"args":["changed"]}]))
                if path.path in ("/passed","/failed"):
                    result.append((path.path,parse_qs(path.query)))
                    done.set()
                self.send_response(200)
                self.end_headers()
            def log_message(self,*args):
                pass
        with http.server.ThreadingHTTPServer(("127.0.0.1",0),Server) as server:
            base = f"http://127.0.0.1:{server.server_port}"
            (ui / "fixture.js").write_text("const BASE="+json.dumps(base)+", CWD="+json.dumps(str(cwd))+";\n"+WAIT+DRIVER)
            for js in (ui/"fixture.js",resources/"terminal-ui/terminal.js"):
                subprocess.run(["node","--check",js],check=True)
            threading.Thread(target=server.serve_forever,daemon=True).start()
            name = subprocess.check_output(["/usr/libexec/PlistBuddy","-c","Print CFBundleExecutable",copy/"Contents/Info.plist"],text=True).strip()
            env = dict(HOME=str(home),TMPDIR=temp,PATH="/opt/homebrew/bin:/usr/bin:/bin",OWNBROWSE_CEF_UI_DIR=str(ui),
                       OWNBROWSE_CEF_DATA_DIR=str(data),OWNBROWSE_CEF_TERMINAL_SHELL="/bin/sh")
            with (root/"host.log").open("w+") as log:
                child = subprocess.Popen([copy/"Contents/MacOS"/name],env=env,stdout=log,stderr=log)
                try:
                    assert done.wait(35) and result == [("/passed",{})], (result,(root/"host.log").read_text(errors="replace")[-2200:])
                finally:
                    server.shutdown()
                    if child.poll() is None:
                        script=f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({child.pid}).terminate"
                        try:
                            subprocess.run(["osascript","-l","JavaScript","-e",script],check=True,timeout=5,stdout=subprocess.DEVNULL)
                            child.wait(timeout=5)
                        finally:
                            if child.poll() is None:
                                child.kill()
                                child.wait()
    print("PASS xterm, foreground interrupt, alternate screen, fit and PTY resize, sealed argv/cwd, reopen, exit status and space isolation")


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve(strict=True))
