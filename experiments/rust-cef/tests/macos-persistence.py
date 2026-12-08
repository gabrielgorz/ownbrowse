"""Run a two-launch localhost fixture against a staged Ownbrowse CEF .app."""
from macos_bundle import app_executable
import http.server
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlsplit


# Higher than the clock-derived ID, so deleting the last space forces ID reuse on restart.
FIRST = 8_000_000_000_000
PAGE = """<!doctype html><script>
(async () => {
  const [, , step, write] = location.pathname.split('/');
  const cookie = document.cookie.split('; ').find(c => c.startsWith('space=')) || '';
  const data = new URLSearchParams({cookie, storage: localStorage.getItem('space') || '',
                                   bridge: typeof ownbrowse + '/' + typeof cefQuery});
  if (write) {
    document.cookie = 'space=' + write + '; Max-Age=3600; Path=/; SameSite=Lax';
    localStorage.setItem('space', write);
  }
  await fetch('/proof/' + step + '?' + data);
  location.replace('/ready/' + step);
})();
</script>"""
SHELL = """
(async () => {
  const {request} = window.ownbrowse;
  const base = ORIGIN, first = FIRST_ID;
  const go = path => request('navigate', {url:base + path});
  const check = (condition, message) => { if (!condition) throw Error(message); };
  const visit = async (step, write) => {
    await go('/visit/' + step + (write ? '/' + write : ''));
    for (let n = 0; n < 100; n++) {
      const state = await request('state');
      if (state.navigation[state.tab].url === base + '/ready/' + step) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error('visit ' + step);
  };
  const create = (name, privateSpace=false) => request('create_space', {name, private:privateSpace});
  const prefs = await request('preferences');
  const favorites = await request('favorites');
  const start = await request('state');
  if (PHASE === 1) {
    check(start.favorites_writable && !favorites.items.length && !favorites.folders.length, 'empty favorites');
    await request('favorite_edit', {op:'addItem', url:base+'/favorite', title:'Fixture', t:1, parent:'', index:0});
    await request('set_preferences', {...prefs, theme:'light'});
    await visit('first-write', 'first');
    check((await create('Second')).active_space === first + 1, 'second ID');
    await visit('second-write', 'second');
    const gone = (await create('Deleted')).active_space;
    check(gone === first + 2, 'deleted ID');
    await visit('deleted-write', 'deleted');
    await request('switch_space', {space:first + 1});
    await request('delete_space', {space:gone});
    await create('Private', true);
    await visit('private-write', 'private');
    await visit('private-read');
    await request('switch_space', {space:first + 1});
  } else {
    check(start.active_space === first + 1 && start.spaces.length === 2, 'session restore');
    check(start.urls.includes(base+'/done/1'), 'active tab restore');
    check(prefs.theme === 'light' && favorites.items[0]?.url === base+'/favorite', 'preferences/favorites restore');
    check((await request('history', {query:'first-write'})).length, 'history restore');
    check(!(await request('history', {query:'private-write'})).length, 'private history');
    await visit('second-read');
    await request('switch_space', {space:first});
    await visit('first-read');
    check((await create('Reused')).active_space === first + 2, 'reuse fixture');
    await visit('reused-read');
    await create('Private', true);
    await visit('private-restart');
    await request('switch_space', {space:first});
    await request('set_preferences', {...prefs, session_per_space:false});
    await create('Shared A');
    await visit('shared-write','shared');
    await create('Shared B');
    await visit('shared-read');
    await create('Private while sharing',true);
    await visit('shared-private');
  }
  await go('/done/' + PHASE);
})().catch(e => window.ownbrowse.request('navigate', {url:ORIGIN+'/error?message='+encodeURIComponent(e.message)}));
"""


def run(app):
    proofs, errors, done = {}, [], threading.Event()

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            url = urlsplit(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if url.path.startswith("/visit/"):
                self.wfile.write(PAGE.encode())
            elif url.path.startswith("/proof/"):
                proofs[url.path.split("/")[-1]] = parse_qs(url.query, keep_blank_values=True)
            elif url.path == "/error":
                errors.append(parse_qs(url.query))
                done.set()
            elif url.path == f"/done/{phase}":
                done.set()

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-persistence-") as tmp, \
            http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        root = Path(tmp).resolve()
        data, ui, home = (root / name for name in ("profile", "ui", "home"))
        for path in (data, ui, home):
            path.mkdir(mode=0o700)
        (data / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        (data / "spaces").mkdir()
        session = data / "spaces/session-v1.json"
        session.write_text(json.dumps({"format": "ownbrowse-cef-session-v1", "activeSpace": FIRST,
            "spaces": [{"id": FIRST, "name": "First", "color": "#123456", "tabs": [], "pinnedTabs": []}]}))
        (ui / "index.html").write_text('<!doctype html><script src="fixture.js" defer></script>')
        origin = json.dumps(f"http://127.0.0.1:{server.server_port}")
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = dict(PATH=os.defpath, HOME=str(home), TMPDIR=tmp, OWNBROWSE_CEF_DATA_DIR=str(data),
                   OWNBROWSE_CEF_UI_DIR=str(ui))
        for phase in (1, 2):
            done.clear()
            script = SHELL.replace("ORIGIN", origin).replace("FIRST_ID", str(FIRST)).replace("PHASE", str(phase))
            (ui / "fixture.js").write_text(script)
            with (root / "host.log").open("w+") as log:
                proc = subprocess.Popen([app_executable(app)], env=env, stdout=log, stderr=log)
                try:
                    if not done.wait(20) or errors:
                        log.flush()
                        raise AssertionError((phase, errors, proofs, (root / "host.log").read_text(errors="replace")[-2000:]))
                finally:
                    if proc.poll() is None:
                        quit_app = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
                        try:
                            subprocess.run(["osascript", "-l", "JavaScript", "-e", quit_app], check=True, timeout=4)
                            proc.wait(timeout=8)
                        finally:
                            if proc.poll() is None:
                                proc.kill()
                                proc.wait()
                assert proc.returncode == 0, proc.returncode
            assert not any(space["name"] == "Private" for space in json.loads(session.read_text())["spaces"])
            assert not (data / f"chromium/space-{FIRST + 3}").exists()
        server.shutdown()
        expected = {"first-write": "", "second-write": "", "deleted-write": "", "private-write": "",
                    "private-read": "private", "second-read": "second", "first-read": "first",
                    "reused-read": "", "private-restart": "", "shared-write": "", "shared-read":"shared", "shared-private":""}
        assert proofs == {step: {"cookie": ["space=" + value if value else ""], "storage": [value],
                                 "bridge": ["undefined/undefined"]} for step, value in expected.items()}, proofs
        print("PASS: two launches, preferences, session, history, favorites, persistent cookie and localStorage"
              " per normal space, fresh storage on ID reuse, ephemeral private space and shell isolation")


if __name__ == "__main__":
    if sys.platform != "darwin" or len(sys.argv) != 2:
        sys.exit("Usage on macOS: python3 macos-persistence.py /path/to/ownbrowse-cef.app")
    run(Path(sys.argv[1]).resolve(strict=True))
