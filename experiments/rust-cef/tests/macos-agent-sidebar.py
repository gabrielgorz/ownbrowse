"""Exercise Arc tab moves, native sidebar shortcut and an approved synthetic provider on one temporary CEF config."""
from macos_bundle import app_executable
import http.server
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import unquote

DRIVER = """
(async () => {
  const el = id => document.getElementById(id), req = (op, payload={}) => ownbrowse.request(op, payload);
  async function wait(name, test) {
    for (let i=0; i<320; i++) { if (await test()) return; await new Promise(r=>setTimeout(r,80)); }
    throw Error(name);
  }
  await wait('Arc ready',()=>!el('sidebar-toggle').hidden);
  await req('navigate',{url:BASE+'/site'});
  await wait('site Cmd+B',()=>el('tabs-sidebar').dataset.display==='collapsed');
  const wide=document.querySelector('main').getBoundingClientRect().left;
  el('sidebar-edge').dispatchEvent(new PointerEvent('pointerenter'));
  await wait('peek beside live page',()=>el('tabs-sidebar').dataset.display==='peek' && document.querySelector('main').getBoundingClientRect().left>wide+40);
  el('tabs').firstChild.click();
  await wait('selection closes peek',()=>el('tabs-sidebar').dataset.display==='collapsed');
  el('sidebar-toggle').click();
  await wait('permanent sidebar',()=>el('tabs-sidebar').dataset.display==='open');
  await req('new_tab'); await req('navigate',{url:BASE+'/second'});
  const before=await req('state'), first=before.navigation[0].id, second=before.navigation[before.tab].id;
  await req('split',{enabled:true,other:first});
  await wait('split and DOM tabs',()=>document.querySelector('main').dataset.split==='true' && el('tabs').children.length===before.urls.length);
  const transfer=new DataTransfer();
  const drag=(node,type)=>node.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer}));
  drag(el('tabs').children[before.tab],'dragstart'); drag(el('tabs').children[0],'drop');
  await wait('host order and split survive drag',async()=>{
    const st=await req('state');
    return st.navigation[0].id===second && st.navigation[st.tab].id===second &&
      st.pair.map(i=>st.navigation[i].id).join() === [second,first].join();
  });
  await req('navigate',{url:BASE+'/agent'});
  const accent=()=>getComputedStyle(document.documentElement).getPropertyValue('--fixture-agent').trim();
  await wait('approved CSS and clone visible',()=>accent()==='plum' && !el('custom-navigation').hidden);
  await req('navigate',{url:BASE+'/undo'});
  await wait('Undo restores both UI layers',()=>accent()==='' && el('custom-navigation').hidden);
  await req('navigate',{url:BASE+'/passed'});
})().catch(e=>ownbrowse.request('navigate',{url:BASE+'/error/'+encodeURIComponent(e.message)}));
"""

FAKE = """
from pathlib import Path
import sys
prompt = sys.stdin.read()
if 'A: plum' not in prompt:
    print('QUESTION: Which color?')
elif not Path('interface/interface.json').exists():
    print('NEEDS_CLONE: Change navigation')
else:
    Path('style.css').write_text(':root { --fixture-agent: plum; }')
    print('Changed style.css')
"""


def run(app):
    palette = runpy.run_path(str(Path(__file__).with_name("macos-palette.py")))
    hits = []

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(unquote(self.path))
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(palette["PAGE"].encode() if self.path == "/site" else b"<title>Fixture</title>")

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-sidebar-") as tmp, http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        root = Path(tmp).resolve()
        data, home, ui, programs = [root / name for name in ("data","home","ui","bin")]
        for folder in (data, home, programs):
            folder.mkdir(mode=0o700)
        (data / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        resource = app / "Contents/Resources"
        shutil.copytree(resource / "ui", ui)
        html = ui / "index.html"
        html.write_text(html.read_text().replace("</head>", '<script defer src="fixture.js"></script></head>'))
        base = f"http://127.0.0.1:{server.server_port}"
        (ui / "fixture.js").write_text("const BASE="+json.dumps(base)+";\n"+DRIVER)
        provider = programs / "claude"
        provider.write_text(f"#!{sys.executable}\n"+FAKE)
        provider.chmod(0o700)
        env = dict(HOME=str(home), PATH=str(programs), SHELL="/usr/bin/false", TMPDIR=tmp)
        node = shutil.which("node")
        assert node
        sidecar = resource / "toolchain/experiments/rust-cef/agents/bridge.cjs"
        click = root / "click"
        subprocess.run(["clang", "-Wno-deprecated-declarations","-fobjc-arc","-x","objective-c","-framework","AppKit","-framework","CoreGraphics","-","-o",click],input=palette["CLICK"],text=True,check=True)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with (root / "host.log").open("w+") as log, subprocess.Popen([node,sidecar,data/"agent","claude"],env=env,
                stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as agent:
            number=0
            def ask(op, **payload):
                nonlocal number
                number += 1
                agent.stdin.write(json.dumps(dict(id=number,op=op,**payload))+"\n")
                agent.stdin.flush()
                item=json.loads(agent.stdout.readline())
                assert item["id"]==number and item["ok"], item
                return item["result"]
            proc=subprocess.Popen([app_executable(app)], env={**env,"PATH":os.defpath,
                "OWNBROWSE_CEF_DATA_DIR":str(data),"OWNBROWSE_CEF_UI_DIR":str(ui)}, stdout=log,stderr=log)
            def wait(path):
                for _ in range(320):
                    if path in hits: return
                    if proc.poll() is not None or any(h.startswith("/error/") for h in hits): break
                    time.sleep(.06)
                raise AssertionError((path,hits,(root/"host.log").read_text(errors="replace")[-700:]))
            try:
                wait("/ready")
                keys=palette["KEYS"].replace('keystroke "l" using command down','keystroke "b" using command down')
                def key(step):
                    subprocess.run(["osascript","-e",keys,str(proc.pid),step],check=True,timeout=6)
                key("probe")
                if "/focused" not in hits:
                    subprocess.run([click,str(proc.pid)],check=True,timeout=6)
                    key("probe")
                wait("/focused")
                key("address")
                wait("/agent")
                config=data/"agent/cef-config"
                request=dict(text="Fixture color")
                assert ask("ask",**request,cloneFirst=True)["needsApproval"] and not (config/"interface").exists()
                review=ask("prepare")
                assert Path(review["folder"])==config and str(provider) in review["command"]
                assert (config/"AGENTS.md").is_file() and (config/"reference/interface/interface.json").is_file()
                assert ask("approve",token=review["token"])
                assert ask("ask",**request)["question"]=="Which color?"
                request["followUps"]=[dict(question="Which color?",answer="plum")]
                assert ask("ask",**request)["needsClone"]=="Change navigation"
                assert not (config/"interface").exists()
                edit=ask("ask",**request,cloneFirst=True)
                assert edit["canUndo"] and (config/"interface/index.html").read_bytes()==(config/"reference/interface/index.html").read_bytes()
                wait("/undo")
                ask("undo",change=edit["id"])
                wait("/passed")
            finally:
                agent.stdin.close()
                server.shutdown()
                if proc.poll() is None:
                    quit_app=f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
                    try:
                        subprocess.run(["osascript","-l","JavaScript","-e",quit_app],check=True,timeout=5)
                        proc.wait(timeout=6)
                    finally:
                        if proc.poll() is None:
                            proc.kill()
                            proc.wait()
                assert proc.returncode==0, proc.returncode
    print("PASS: site Cmd+B, peek, drag preserves both split IDs, approved synthetic agent in cef-config, real CSS/clone and Undo")


if __name__=="__main__":
    if sys.platform!="darwin" or len(sys.argv)!=2:
        sys.exit("Usage: python3 macos-agent-sidebar.py /path/to/ownbrowse-cef.app")
    run(Path(sys.argv[1]).resolve(strict=True))
