"""Exercise factory CSS, backup/undo and an editable isolated navigation UI on localhost."""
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
from urllib.parse import urlsplit, parse_qs


DRIVER = r"""
const marks = [];
window.addEventListener("message", e => {
 if (e.source === document.querySelector("#custom-navigation iframe")?.contentWindow) marks.push([e.origin, e.data?.stage || e.data?.request?.op]);
});
new MutationObserver(() => {
 const frame = document.querySelector("#custom-navigation iframe");
 if (frame) { marks.push(["frame",frame.src]); frame.addEventListener("load",()=>marks.push(["loaded",frame.src])); }
}).observe(document.querySelector("#custom-navigation"),{childList:true});
document.addEventListener("securitypolicyviolation", e => marks.push([e.violatedDirective,e.blockedURI]));
(async () => {
 const get = id => document.getElementById(id);
 const req = (op, fields={}) => window.ownbrowse.request(op, fields);
 const visit = path => req('navigate', {url:base + path});
 const wait = async (fn, what) => {
   for (let i=0; i<100; i++) { if (await fn()) return; await new Promise(r=>setTimeout(r,80)); }
   const diag = {marks:marks.slice(-4), status:get('boost-status').textContent, rows:get('boost-proposals').textContent};
   if (what.includes('boost') || what.includes('approval') || what.includes('style')) {
     diag.nav=(await req('state')).navigation.map(n=>[n.url,n.title]);
     try { diag.review=await req('boost_review',{url:base+'/boost-page'}); } catch(e) { diag.error=e.message; }
   }
   throw Error(what + ' ' + JSON.stringify(diag));
 };
 await wait(()=>!get('settings').disabled, 'settings unavailable');
 get('settings').click(); get('customization').open = true;
 const css = ':root { --fixture-accent: plum; }';
 await wait(()=>get('custom-folder').textContent.endsWith('cef-config'), 'missing agent config');
 get('custom-css').value = css; get('custom-css').dispatchEvent(new Event('input'));
 get('custom-save').click();
 const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--fixture-accent').trim();
 await wait(()=>accent()==='plum','CSS did not apply');
 get('custom-clone').click();
 await wait(()=>get('custom-clone').disabled,'clone was not created');
 await visit('/edit');
 const toolbar = get('toolbar-controls');
 await wait(()=>toolbar.children[0].id === 'page-tools', 'declarative order');
 if (!layersOnly) {
   await wait(async () => {
     const s = await req('state');
     return s.navigation[s.tab].url === base + '/clone-worked';
   }, 'isolated navigation bridge');
 }
 await wait(()=>document.documentElement.dataset.theme==='light','agent settings did not apply');
 get('custom-factory').click();
 await wait(()=>accent()==='' && !get('navigation').hidden && document.documentElement.dataset.theme==='dark','factory pause');
 get('custom-factory').click();
 await wait(()=>accent()==='plum' && document.documentElement.dataset.theme==='light','resume customization');
 get('custom-reset').click(); get('custom-cancel').click();
 if (accent()!=='plum') throw Error('cancel changed CSS');
 get('custom-reset').click(); get('custom-restore').click();
 await wait(()=>accent()==='' && document.documentElement.dataset.theme==='dark' && !get('custom-undo').hidden && !get('navigation').hidden, 'factory restore');
 if ((await req('preferences')).check_updates!==false) throw Error('lost update opt-out');
 get('custom-undo').click();
 await wait(()=>accent()==='plum' && toolbar.children[0].id==='page-tools','undo did not restore both layers');
 await wait(()=>document.documentElement.dataset.theme==='light', 'undo settings');
 if (!layersOnly) {
   // Keep the editable clone from moving the active tab during the site-style review.
   get('custom-factory').click();
   await wait(()=>get('custom-navigation').hidden, 'pause clone before review');
   const target = base+'/boost-page';
   const title = async () => (await req('state')).navigation.find(n=>n.url===target)?.title;
   await visit('/boost-page');
   await wait(async()=> (await title())==='Boost applied' && get('address').value===target,'automatic boost application');
   get('boosts').open=true;
   get('boost-review').click();
   const button = op => get('boost-proposals').querySelector('button[data-action="'+op+'"]');
   await wait(()=>button('toggle_proposal'), 'automatic style toggle');
   button('toggle_proposal').click();
   await wait(async()=> (await title())==='No boost','automatic boost disabled');
   await req('security_save',{require_approval:true});
   get('boost-review').click();
   await wait(()=>button('approve_proposal') && get('boost-proposals').querySelector('pre').textContent.includes('--boost-fixture'),'proposal CSS not displayed');
   button('approve_proposal').click();
   await wait(()=>button('revoke_reviewed_boost'),'approval not listed');
   await wait(async()=> (await title())==='Boost applied', 'approved site CSS not applied');
   button('revoke_reviewed_boost').click();
   await wait(()=>!button('revoke_reviewed_boost') && button('approve_proposal'), 'revoked approval still listed');
   await wait(async()=> (await title())==='No boost', 'site CSS not revoked');
   get('custom-factory').click();
   await wait(()=>!get('custom-navigation').hidden, 'resume clone');
   await req('new_private_tab');
   await wait(()=>get('custom-navigation').hidden && !get('navigation').hidden,'private clone remained visible');
 }
 await visit('/passed');
})().catch(e => window.ownbrowse.request('navigate', {url:base+'/failed?error='+encodeURIComponent(e.message)}));
"""
CUSTOM = r"""
(async () => {
  parent.postMessage({stage:'script loaded'}, '*');
  const state = await ownbrowseNav.request('state');
  parent.postMessage({stage:'state returned'}, '*');
  if (Object.keys(state).sort().join(',') !== 'count,tab' || typeof ownbrowse !== 'undefined'
      || typeof cefQuery !== 'undefined') return;
  try { await ownbrowseNav.request('vault_state'); return; } catch {}
  try { await fetch(BASE + '/offline'); return; } catch {}
  parent.postMessage({stage:"offline confirmed"}, "*");
  if (document.querySelector('h1')?.textContent === 'Synthetic clone') {
    await ownbrowseNav.request('navigate', {url:BASE + '/clone-worked'});
  }
})();
"""


def run(app, layers_only):
    finished, paths, errors = threading.Event(), [], []
    with tempfile.TemporaryDirectory(prefix="ownbrowse-custom-ui-") as tmp:
        root = Path(tmp).resolve()
        home, ui, data = [root / key for key in ("home", "ui", "data")]
        for folder in (home, ui, data):
            folder.mkdir(mode=0o700)
        config = data / "agent/cef-config"

        class Site(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                url = urlsplit(self.path)
                paths.append(url.path)
                if url.path == "/edit":
                    (config / "settings.json").write_text(json.dumps({"theme":"light","check_updates":False}))
                    (config / "boosts.json").write_text(json.dumps([{"name":"Fixture style","sites":["127.0.0.1"],"css":"body { --boost-fixture: yes }"}]))
                    clone = config / "interface"
                    layout = json.loads((clone / "interface.json").read_text())
                    layout["toolbar"] = ["page-tools", "new-tab"]
                    (clone / "interface.json").write_text(json.dumps(layout))
                    if not layers_only:
                        (clone / "index.html").write_text('<!doctype html><h1>Synthetic clone</h1><script src="nav.js"></script><script src="shell.js"></script>')
                        (clone / "shell.js").write_text(CUSTOM.replace("BASE",json.dumps(base)))
                if url.path == "/failed":
                    errors.append(parse_qs(url.query))
                self.send_response(200)
                self.send_header("Content-Type","text/html")
                self.end_headers()
                if url.path == "/boost-page":
                    self.wfile.write(b"<body><title>No boost</title><script>setInterval(()=>{document.title=getComputedStyle(document.body).getPropertyValue('--boost-fixture').trim() === 'yes'?'Boost applied':'No boost'},70)</script>")
                if url.path in ("/passed", "/failed"):
                    finished.set()

            def log_message(self, *args):
                pass

        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
            base = f"http://127.0.0.1:{server.server_port}"
            resources = app / "Contents/Resources/ui"
            for name in ("shell.js","style.css","customization.js"):
                shutil.copy2(resources / name, ui / name)
            html = (resources / "index.html").read_text().replace("</head>", '<script defer src="fixture.js"></script></head>')
            (ui / "index.html").write_text(html)
            (ui / "fixture.js").write_text(f"const base={json.dumps(base)}, layersOnly={json.dumps(layers_only)};\n" + DRIVER)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            env = dict(PATH=os.defpath, HOME=str(home), TMPDIR=tmp, OWNBROWSE_CEF_DATA_DIR=str(data), OWNBROWSE_CEF_UI_DIR=str(ui))
            with (root / "host.log").open("w+") as log:
                proc = subprocess.Popen([app_executable(app)], env=env, stdout=log, stderr=log)
                try:
                    assert finished.wait(65) and not errors and "/offline" not in paths, (errors, paths, (root / "host.log").read_text(errors="replace")[-1600:])
                    assert (config / "AGENTS.md").is_file() and (config / "reference/interface/shell.js").is_file()
                    assert (config / "style.css").read_text().endswith("plum; }")
                finally:
                    server.shutdown()
                    if proc.poll() is None:
                        quit_app = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
                        try:
                            subprocess.run(["osascript","-l","JavaScript","-e",quit_app], check=True, timeout=5)
                            proc.wait(timeout=6)
                        finally:
                            if proc.poll() is None:
                                proc.kill()
                                proc.wait()
                    assert proc.returncode == 0, proc.returncode
    print("PASS: CSS editing, agent folder, declarative toolbar, factory pause/resume, preferences, retained update opt-out, backup, cancel and undo"
          + ("" if layers_only else ", isolated alternate HTML/JS, limited navigation, offline, private fallback and automatic CSS, explicit review and exact-origin revocation"))


if __name__ == "__main__":
    if sys.platform != "darwin" or len(sys.argv) not in (2,3):
        sys.exit("Usage: python3 macos-customization.py /path/to/ownbrowse-cef.app [--layers-only]")
    run(Path(sys.argv[1]).resolve(strict=True), sys.argv[2:] == ["--layers-only"])
