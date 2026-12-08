"""Exercise lazy restore, split recovery, idle tabs and private renderer death in a temporary profile."""
from macos_bundle import app_executable
import http.server
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlsplit, parse_qs

SHELL = r"""
(async () => {
 const req = (name, payload = {}) => window.ownbrowse.request(name, payload);
 const origin = ORIGIN;
 const check = (value, why) => { if (!value) throw Error(why); };
 const wait = async (why, test) => {
   for (let n = 0; n < 260; n++) {
     const s = await req("state");
     if (test(s)) return s;
     await new Promise(r => setTimeout(r, 50));
   }
   throw Error(why);
 };
 const go = path => req("navigate", {url: origin + path});
 const loaded = path => wait(path, s => s.navigation[s.tab].title === path);
 const prefs = await req("preferences");
 if (PHASE === 1) {
   const start = await loaded("/restored/179");
   check(start.urls.length === 201 && start.tab === 180 && !start.can_add_tab, "200 loose and one pinned");
   check(start.navigation.filter(n => !n.sleeping).length === 1 && start.navigation[0].title === "Pin", "one live view");
   let rejected = false;
   try { await req("new_tab"); } catch { rejected = true; }
   check(rejected, "full host rejected new tab");
   await req("split", {enabled:true, other:start.navigation[23].id});
   const pair = await wait("chosen split", s => s.navigation[23].title === "/restored/22");
   check(pair.tab === 180 && String(pair.pair) === "180,23" && pair.navigation.filter(n => !n.sleeping).length === 2, "split woke only the chosen neighbor");
   await wait("external link queued at capacity", s => s.handoff_error && !s.can_add_tab);
   const closed = await req("close_tab", {tab:1});
   check(String(closed.pair) === "179,22" && closed.can_add_tab, "reindexed pair");
   const handoff = await loaded("/external");
   check(!handoff.handoff_error && !handoff.private_tabs[handoff.tab], "queued external link delivered to a normal tab");
   await req("set_preferences", {...prefs, restore_tabs:false});
   check((await req("sessions")).spaces.every(s => !s.tabs.length), "source snapshot stripped");
 } else {
   const start = await req("state");
   check(!prefs.restore_tabs && start.urls.length === 2 && start.pinned_tabs[0] && start.navigation[0].sleeping, "pins only relaunch");
   await req("set_preferences", {...prefs, restore_tabs:true, sleep_after_min:0.001, archive_after_hours:0});
   await go("/idle"); await loaded("/idle");
   const idle = (await req("state")).tab;
   await req("new_tab"); await go("/neighbor"); await loaded("/neighbor");
   let s = await wait("idle view released", s => s.navigation[idle].sleeping);
   check(!s.navigation[s.tab].sleeping, "selected tab protected");
   await req("split", {enabled:true, other:s.navigation[idle].id});
   await wait("woke chosen split neighbor", s => !s.navigation[idle].sleeping && s.navigation[idle].title === "/idle");
   await go("/failed");
   s = await wait("retry visible", s => s.navigation[s.tab].failure === "load" &&
     !document.querySelector("#pane-first").hidden && !document.querySelector("#retry-first").hidden);
   check(s.split && s.navigation[idle].title === "/idle", "neighbor survived load failure");
   document.querySelector("#retry-first").click();
   await wait("retry failed", s => s.navigation[s.tab].failure === "load");
   await req("select", {tab:idle}); await go("/allow"); await loaded("/allow");
   document.querySelector("#retry-first").click();
   await wait("retry recovered exact tab", s => !s.navigation[s.pair[0]].failure && s.navigation[s.pair[0]].title === "/failed");
   await req("split", {enabled:false});
   await req("select", {tab:idle});
   await req("set_preferences", {...prefs, restore_tabs:true, sleep_after_min:0.001, archive_after_hours:0.00001});
   let archived = [];
   for (let n=0;n<150;n++) {
     archived = await req("idle_list");
     if (archived.length) break;
     await new Promise(r => setTimeout(r, 80));
   }
   check(archived.length === 1 && archived[0].url === origin+"/failed", "loose idle page archived: " + JSON.stringify({archived,state:await req("state"),prefs:await req("preferences")}));
   check(!(await req("archive_list")).some(t => t.url === archived[0].url), "independent closed stack");
   await req("idle_open",{url:archived[0].url,at:archived[0].at}); await loaded("/failed");
   await req("set_preferences", {...prefs, restore_tabs:true, sleep_after_min:0, archive_after_hours:0});
   await go("/before-crash"); await loaded("/before-crash");
   await req("create_space", {name:"Private", private:true});
   await go("/private"); await loaded("/private");
   await go("/crash");
   s = await wait("renderer crash visible", s => s.navigation[s.tab].failure === "crash" &&
     !document.querySelector("#retry-first").hidden);
   const id = s.navigation[s.tab].id;
   document.querySelector("#retry-first").click();
   s = await loaded("/crash");
   check(!s.navigation[s.tab].failure && s.navigation[s.tab].id === id && s.private_tabs[s.tab], "private renderer recovered in place");
   await go("/check-cookie"); await loaded("/check-cookie");
   const count = s.urls.length;
   await go("/popup-source");
   s = await wait("popup tab missing", s => s.urls.includes(origin+"/popup"));
   const popup = s.urls.indexOf(origin+"/popup");
   if (s.tab !== popup) await req("select", {tab:popup});
   s = await loaded("/popup");
   check(s.urls.length === count+1 && s.private_tabs[s.tab], "HTTP popup became a private tab");
   await go("/window-source");
   s = await wait("window.open tab missing", s => s.urls.includes(origin+"/window-popup"));
   const child = s.urls.indexOf(origin+"/window-popup");
   if (s.tab !== child) await req("select", {tab:child});
   s = await loaded("/window-popup");
   check(s.urls.length === count+2 && s.private_tabs[s.tab] && s.urls.every(url => !url.startsWith("file:")), "only the web window.open target entered the private space");
   await go("/relaunch-source");
   s = await loaded("/external-second");
   check(s.active_space === 7 && !s.private_tabs[s.tab], "secondary launch entered the normal space");
 }
 await go("/done/"+PHASE);
})().catch(async err => {
 const req = (name,payload={}) => window.ownbrowse.request(name,payload);
 try { await req("switch_space",{space:7}); } catch {}
 await req("navigate",{url:ORIGIN+"/error?message="+encodeURIComponent(err.message)});
});
"""


def renderers(parent):
    children = subprocess.run(["pgrep", "-P", str(parent)], capture_output=True, text=True).stdout.split()
    result = set()
    for child in children:
        command = subprocess.run(["ps", "-p", child, "-o", "command="], capture_output=True, text=True).stdout
        if "--type=renderer" in command:
            result.add(int(child))
    return result


def renderer_times(parent):
    pids = renderers(parent)
    if not pids:
        return {}
    rows = subprocess.run(["ps", "-p", ",".join(map(str, pids)), "-o", "pid=,time="],
                          text=True, capture_output=True, check=True).stdout.splitlines()
    result = {}
    for row in rows:
        pid, cpu_time = row.split()
        seconds = 0.0
        for unit in cpu_time.split(":"):
            seconds = 60 * seconds + float(unit)
        result[int(pid)] = seconds
    return result


def run(app):
    hits, errors = [], []
    done, killed = threading.Event(), threading.Event()
    private_cookie = []
    relaunches = []

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            url = urlsplit(self.path)
            hits.append(url.path)
            if url.path == "/failed" and "/allow" not in hits:
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            if url.path == "/kill-private" and not killed.is_set():
                # Only the private document runs the bounded CPU loop below. Select that renderer by CPU time.
                before = renderer_times(proc.pid)
                time.sleep(.45)
                after = renderer_times(proc.pid)
                busy = [pid for pid in before.keys() & after.keys() if after[pid] - before[pid] > .20]
                if len(busy) != 1:
                    errors.append(f"could not identify the fixture private renderer: {busy}")
                    done.set()
                    return
                killed.set()
                os.kill(busy[0], signal.SIGKILL)
                return
            if url.path in {"/check-cookie", "/popup", "/window-popup"}:
                private_cookie.append(self.headers.get("Cookie"))
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            if url.path == "/private":
                self.send_header("Set-Cookie", "private=fixture; Path=/")
            self.end_headers()
            self.wfile.write(f"<title>{url.path}</title>".encode())
            if url.path == "/crash" and not killed.is_set():
                self.wfile.write(b"""<script>setTimeout(() => {
                    fetch('/kill-private'); const end = performance.now() + 3000;
                    while (performance.now() < end) {}
                }, 100)</script>""")
            if url.path == "/relaunch-source" and not relaunches:
                relaunches.append(subprocess.Popen([app_executable(app), origin + "/external-second"],
                    env=fixture_env, stdout=log, stderr=log))
            if url.path == "/external-second" and self.headers.get("Cookie"):
                errors.append("External URL received a private cookie")
            if url.path == "/popup-source":
                self.wfile.write(b'<a target="_blank" href="/popup">Open fixture</a><script>onload=()=>document.querySelector("a").click()</script>')
            if url.path == "/window-source":
                self.wfile.write(b'<script>onload=()=>{window.open("file:///not-a-page");window.open("/window-popup")}</script>')
            if url.path.startswith("/done/"):
                done.set()
            elif url.path == "/error":
                errors.append(parse_qs(url.query))
                done.set()

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-tab-lifecycle-") as tmp, \
            http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        root = Path(tmp).resolve()
        profile, home, ui = (root / name for name in ("profile", "home", "ui"))
        profile.mkdir(mode=0o700)
        home.mkdir(mode=0o700)
        shutil.copytree(app / "Contents/Resources/ui", ui)
        index = ui / "index.html"
        index.write_text(index.read_text().replace("</body>", '<script src="fixture.js"></script></body>'))
        (profile / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        (profile / "spaces").mkdir()
        origin = f"http://127.0.0.1:{server.server_port}"
        snapshot = profile / "spaces/session-v1.json"
        snapshot.write_text(json.dumps({"format":"ownbrowse-cef-session-v1","activeSpace":7,"spaces":[{
            "id":7, "name":"Fixture", "color":"#334455", "pinnedTabs":[{"url":origin+"/pin","title":"Pin"}],
            "tabs":[{"url":origin+f"/restored/{n}","title":f"Tab {n}","active":n==179} for n in range(200)]}]}))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        for phase in (1, 2):
            if phase == 2:
                # Allow this fixture origin to exercise Chromium's popup callbacks without a physical click.
                partition = profile / "chromium/Default/Preferences"
                chrome = json.loads(partition.read_text())
                settings = chrome.setdefault("profile", {}).setdefault("content_settings", {}).setdefault("exceptions", {})
                settings.setdefault("popups", {})[origin + ",*"] = {"setting": 1}
                partition.write_text(json.dumps(chrome))
            (ui / "fixture.js").write_text(SHELL.replace("ORIGIN", json.dumps(origin)).replace("PHASE", str(phase)))
            done.clear()
            with (root / "log").open("w+") as log:
                fixture_env = dict(HOME=str(home), TMPDIR=str(root), PATH=os.defpath,
                    OWNBROWSE_CEF_UI_DIR=str(ui), OWNBROWSE_CEF_DATA_DIR=str(profile))
                args = [app_executable(app)]
                if phase == 1:
                    args.append(origin + "/external")
                proc = subprocess.Popen(args, stdout=log, stderr=log, env=fixture_env)
                try:
                    deadline = time.monotonic() + 65
                    while not done.wait(.1) and proc.poll() is None and time.monotonic() < deadline:
                        pass
                    log.flush()
                    assert done.is_set() and not errors, (phase, errors, hits[-25:], (root/"log").read_text(errors="replace")[-3000:])
                finally:
                    for secondary in relaunches:
                        try:
                            secondary.wait(timeout=3)
                        except subprocess.TimeoutExpired:
                            secondary.terminate()
                            secondary.wait(timeout=3)
                    if proc.poll() is None:
                        try:
                            subprocess.run(["osascript","-l","JavaScript","-e",
                                f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"],
                                check=True, timeout=4, stdout=subprocess.DEVNULL)
                            proc.wait(timeout=6)
                        finally:
                            if proc.poll() is None:
                                proc.kill()
                                proc.wait()
                assert proc.returncode == 0, proc.returncode
            if phase == 1:
                assert {h for h in hits if h.startswith("/restored/")} == {"/restored/179", "/restored/22"}, hits
                assert json.loads(snapshot.read_text())["spaces"][0]["tabs"] == []
        assert killed.is_set() and private_cookie == ["private=fixture"] * 3, private_cookie
        assert "/pin" not in hits and "/private" not in snapshot.read_text()
        print("PASS: 200 loose tabs + pin, lazy restore, restore_tabs off, chosen split, sleep and idle archive, "
              "load retry, private renderer recovery, isolated popup and external handoff at capacity and from private")


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve(strict=True))
