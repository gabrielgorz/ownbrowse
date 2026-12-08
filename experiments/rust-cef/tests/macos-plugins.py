"""Run the native picker and installed CEF plugin UI against a temporary loopback fixture."""
from macos_bundle import app_executable
import http.server
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
from urllib.parse import unquote

DRIVER = r"""
(async () => {
  const $ = s => document.querySelector(s), api = window.ownbrowse.request;
  const wait = async (check, label) => {
    for (let i=0;i<200;i++) {
      if (await check()) return;
      await new Promise(r => setTimeout(r,80));
    }
    throw Error(label + " · " + $("#plugin-status").textContent + " · " + $("#plugin-message").textContent + " · " + $("#plugin-panel-name").textContent);
  };
  const page = path => api("navigate",{url:BASE+path});
  const marker = () => getComputedStyle(document.documentElement).getPropertyValue("--approved-fixture").trim();
  const button = title => [...$("#plugin-installed").querySelectorAll("button")].find(b=>b.textContent===title);
  await wait(()=>!$("#settings").disabled,"settings");
  $("#settings").click(); $("#plugins").open=true;
  if (PHASE===1) {
    await api("security_save",{require_approval:true});
    await page("/pick");
    $("#plugin-pick").click();
    await wait(()=>!$("#plugin-review").hidden,"native selection");
    if (!$("#plugin-hash").textContent.match(/[0-9a-f]{64}$/) || !$("#plugin-permissions").textContent.includes("active tab"))
      throw Error("missing review");
    let stale = false;
    try { await api("plugin",{op:"approve",hash:"0".repeat(64)}); } catch { stale = true; }
    if (!stale) throw Error("stale approval accepted");
    await page("/reviewed");
    await wait(async()=> (await api("state")).navigation.some(e=>e.title==="Source changed"),"source changed");
    if (marker() || button("Approved command")) throw Error("active before approval");
    $("#plugin-approve").click();
  }
  await wait(()=>marker()==="original" && button("Approved command"),"approved theme and list");
  await page("/ordinary");
  await wait(async()=> (await api("state")).navigation.some(e=>e.title==="Ordinary fixture"),"ordinary tab");
  if (PHASE===1) button("Approved command").click();
  else {
    $("#palette-button").click();
    await wait(()=>$("#palette").open,"open command bar");
    $("#palette-input").value="Approved command";
    $("#palette-input").dispatchEvent(new Event("input",{bubbles:true}));
    const option=()=>[...$("#palette-list").children].find(li=>li.textContent.includes("Local fixture · Approved command"));
    await wait(option,"approved command in palette");
    option().click();
  }
  await wait(()=>$("#plugin-message").textContent==="Local fixture · approved command: Ordinary fixture", "command or denied permission");
  button("Approved panel").click();
  await wait(()=>$("#plugin-panel-name").textContent.includes("Panel verified"),"panel isolation");
  if ($("#plugin-location").hidden || getComputedStyle($("#navigation")).display !== "none") throw Error("panel identity");
  await new Promise(done=>setTimeout(done,950));
  if(PHASE===2) {
    await api("security_save",{require_approval:false});
    await wait(()=>marker()==="changed","automatic same-origin refresh");
    await api("security_save",{require_approval:true});
    button("Revoke plugin").click();
    await wait(()=> !marker() && !button("Approved command") && $("#plugin-close").hidden,"revoke open panel");
    let denied=false;
    try { await api("plugin",{op:"command",id:"fixture",command:"run"}); } catch { denied=true; }
    if(!denied) throw Error("revoked command still available");
    await api("security_save",{require_approval:false});
    await page("/pick-control");
    const count=(await api("state")).urls.length;
    $("#plugin-pick").click();
    await wait(()=>button("Open loopback tab"),"automatic control install from native selection");
    if (!$("#plugin-review").hidden || (await api("state")).urls.length !== count)
      throw Error("automatic install displayed review or opened a tab");
    button("Open loopback tab").click();
    await wait(async()=>{
      const s=await api("state");
      return s.urls.length===count+1 && s.navigation[s.tab].url===BASE+"/opened";
    },"allowed tabs.open");
    button("Navigate loopback tab").click();
    await wait(async()=>{
      const s=await api("state"); return s.urls.length===count+1 && s.navigation[s.tab].url===BASE+"/navigated";
    },"allowed tabs.navigate");
    button("Revoke plugin").click();
    await wait(()=>!button("Open loopback tab"),"control revocation");
  }
  await page("/pass"+PHASE);
})().catch(e=>window.ownbrowse.request("navigate",{url:BASE+"/error/"+encodeURIComponent(e.message)}));
"""

# Ordinary web APIs against only the temporary server. Chromium signals blocked
# peer connections via their ICE state, as in its Connection-Allowlist WPT.
DENIALS = r"""
async function verifyOffline() {
  if (typeof window.ownbrowse !== "undefined" || typeof require !== "undefined") throw Error("privileged bridge");
  let blocked = false;
  try { await fetch(BASE+"/unexpected-fetch"); } catch { blocked = true; }
  if (!blocked) throw Error("fetch allowed");
  await new Promise((ok,bad) => {
    const ws = new WebSocket(BASE.replace("http:", "ws:")+"/unexpected-ws");
    ws.onerror = ok; ws.onopen = () => { ws.close(); bad(Error("WS allowed")); };
  });
  const peers=[new RTCPeerConnection(),new RTCPeerConnection()];
  try {
    const states=peers.map(pc=>new Promise(resolve=>pc.oniceconnectionstatechange=()=>resolve(pc.iceConnectionState)));
    peers.forEach((pc,i) => { pc.onicecandidate = ({candidate}) => { if(candidate) peers[1-i].addIceCandidate(candidate); }; });
    peers[0].createDataChannel("local");
    const offer=await peers[0].createOffer(); await peers[0].setLocalDescription(offer); await peers[1].setRemoteDescription(offer);
    const answer=await peers[1].createAnswer(); await peers[1].setLocalDescription(answer); await peers[0].setRemoteDescription(answer);
    const denied=await Promise.race([Promise.all(states),new Promise(resolve=>setTimeout(()=>resolve([]),1500))]);
    if (denied.length!==2 || !denied.every(s=>s==="failed")) throw Error("WebRTC policy not confirmed: "+denied.join(","));
  } finally { peers.forEach(pc=>pc.close()); }
}
"""

CHOOSE = '''
on run argv
  set pidNumber to (item 1 of argv) as integer
  tell application "System Events"
    tell (first application process whose unix id is pidNumber)
      set frontmost to true
      keystroke "g" using {command down, shift down}
      delay 0.5
      keystroke (item 2 of argv)
      delay 0.45
      key code 36
      delay 0.5
      key code 36
    end tell
  end tell
end run
'''

def run(app):
    paths, result = [], threading.Event()
    picked = threading.Event()

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            paths.append(unquote(self.path))
            if self.path == "/reviewed":
                (folder / "run.js").write_text('plugin.onCommand(()=>plugin.message("changed"));')
                (folder / "theme.css").write_text(":root{--approved-fixture:changed;}")
            body = "<title>" + ("Source changed" if self.path == "/reviewed" else "Ordinary fixture") + "</title>"
            self.send_response(200)
            self.send_header("Content-Type","text/html")
            self.end_headers()
            self.wfile.write(body.encode())
            if self.path == ("/pick" if phase == 1 else "/pick-control"): picked.set()
            if self.path == f"/pass{phase}" or self.path.startswith("/error/"): result.set()

        def log_message(self, *args): pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-plugin-") as tmp, http.server.ThreadingHTTPServer(("127.0.0.1",0),Site) as server:
        root = Path(tmp).resolve()
        home, ui, data, folder = (root/name for name in ("home","ui","profile","examples/plugins/local"))
        for directory in (home,ui,data,folder): directory.mkdir(mode=0o700,parents=True)
        base = f"http://127.0.0.1:{server.server_port}"
        script = "const BASE="+json.dumps(base)+";\n"+DENIALS
        (folder/"plugin.json").write_text(json.dumps(dict(api=0,id="fixture",name="Local fixture",version="1.0.0",
            permissions=["commands","tabs.read","panels","interface.style"], style="theme.css",code="run.js",
            commands=[dict(id="run",title="Approved command")],panels=[dict(id="panel",title="Approved panel",file="panel.html")])))
        (folder/"theme.css").write_text(":root{--approved-fixture:original;}")
        (folder/"run.js").write_text(script + r"""
plugin.onCommand(async id => {
  try {
    await verifyOffline();
    const tab=await plugin.tabs.active();
    let denied=false; try { await plugin.tabs.open(BASE+"/unexpected-tab"); } catch { denied=true; }
    if(!denied || id!=="run") throw Error("undeclared operation");
    await plugin.message("approved command: "+tab.title);
  } catch(e) { await plugin.message("error "+e.message); }
});""")
        (folder/"panel.html").write_text("<!doctype html><title>Panel starting</title><script>"+script+r"""
(async () => {
  try {
    if (typeof plugin !== "undefined" || typeof cefQuery !== "undefined") throw Error("panel bridge");
    await verifyOffline();
    const frame = document.createElement("iframe"); frame.src = BASE+"/unexpected-frame"; document.body.append(frame);
    window.open(BASE+"/unexpected-popup");
    document.title="Panel verified";
    setTimeout(()=>location.assign(BASE+"/unexpected-navigation"),750);
  } catch(e) { document.title=e.message; }
})();</script>""")
        control = root/"examples/plugins/control"
        control.mkdir()
        (control/"plugin.json").write_text(json.dumps(dict(api=0,id="local-control",name="Tab control",version="1.0.0",
            permissions=["commands","tabs.control"],code="tabs.js",
            commands=[dict(id="open",title="Open loopback tab"),dict(id="navigate",title="Navigate loopback tab")])))
        (control/"tabs.js").write_text("const base="+json.dumps(base)+";plugin.onCommand(id=>id==='open'?plugin.tabs.open(base+'/opened'):plugin.tabs.navigate(base+'/navigated'));")
        source = app/"Contents/Resources/ui"
        (ui/"index.html").write_text((source/"index.html").read_text().replace("</head>",'<script defer src="fixture.js"></script></head>'))
        for asset in source.iterdir():
            if asset.is_file() and asset.name!="index.html": shutil.copyfile(asset,ui/asset.name)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        env=dict(HOME=str(home),TMPDIR=tmp,PATH=os.defpath,OWNBROWSE_CEF_UI_DIR=str(ui),OWNBROWSE_CEF_DATA_DIR=str(data))
        try:
            for phase in (1,2):
                result.clear()
                picked.clear()
                (ui/"fixture.js").write_text(f"const PHASE={phase}, BASE={json.dumps(base)};\n"+DRIVER)
                with (root/"host.log").open("w") as log:
                    proc=subprocess.Popen([app_executable(app)],env=env,stdout=log,stderr=log)
                    try:
                        assert picked.wait(24), paths
                        threading.Event().wait(0.8)
                        subprocess.run(["osascript","-",str(proc.pid),str(folder if phase==1 else control)],
                                       input=CHOOSE,text=True,check=True,timeout=8)
                        if not result.wait(35) or f"/pass{phase}" not in paths or any("/unexpected" in p or p.startswith("/error/") for p in paths):
                            raise AssertionError((paths,(root/"host.log").read_text(errors="replace")[-2000:]))
                    finally:
                        if proc.poll() is None:
                            subprocess.run(["osascript","-l","JavaScript","-e",f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"],timeout=5)
                            try: proc.wait(timeout=6)
                            except subprocess.TimeoutExpired: proc.kill(); proc.wait()
                        assert proc.returncode==0,proc.returncode
            assert not list((data/"approved-plugins").glob("*.plugin"))
        finally: server.shutdown()
    print("PASS native folder selection, explicit and automatic install, exact reviewed bytes, restart, same-origin refresh, offline command and panel, allowed tab controls and revocation")

if __name__ == "__main__":
    if sys.platform!="darwin" or len(sys.argv)!=2: sys.exit("Usage: python3 macos-plugins.py /path/to/ownbrowse-cef.app")
    run(Path(sys.argv[1]).resolve(strict=True))
