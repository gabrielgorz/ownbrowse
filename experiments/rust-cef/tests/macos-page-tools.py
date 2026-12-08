"""Exercise native page controls on localhost with a fresh CEF profile."""
from macos_bundle import app_executable
import http.server
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import unquote, urlsplit, parse_qs

DRIVER = """
(async () => {
  const req = window.ownbrowse.request;
  const wait = async (name, check) => {
    for (let n = 0; n < 120; n++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw Error(name);
  };
  const go = async (path, zoom) => {
    await req('navigate', {url:path});
    await wait('navigate '+path+' at '+zoom, async () => {
      const s = await req('state'), row = s.navigation[s.tab];
      return row.url === path && !row.failure && Math.abs(row.zoom - zoom) < 0.001 &&
        (path.endsWith('/fixture.pdf') || path.endsWith('/compat') || row.title === new URL(path).pathname);
    });
  };
  const zoom = step => req('zoom', {step});
  const prefs = await req('preferences');
  if (PHASE === 1) {
    await go(A + '/compat', 1);
    await wait('identity in JS', async () => (await req('state')).navigation.some(n => n.title === 'Identity ready'));
    await go(A + '/fixture.pdf', 1);
    await new Promise(resolve => setTimeout(resolve, 2000));
    if ((await req('downloads')).length !== 0) throw Error('PDF became a download');
    await go(A + '/start', 1);
    await zoom(1); await zoom(1);
    await go(A + '/same', 1.25);
    await req('new_tab');
    await go(B + '/other-port', 1);
    await zoom(-1);
    await req('select', {tab:0});
    const pair = await req('state');
    if (Math.abs(pair.navigation[0].zoom - 1.25) > .001) throw Error('selected origin lost its zoom');
    await req('select', {tab:pair.navigation.length - 1});
    const selected = await req('state');
    if (Math.abs(selected.navigation[selected.tab].zoom - .9) > .001) throw Error('second origin lost its zoom');
    await req('select', {tab:0});
    await go(A + '/again', 1.25);
    await req('new_private_tab');
    await go(A + '/private', 1);
    await zoom(-1);
    await req('switch_space', {space:1});
    await go(A + '/normal', 1.25);
    await req('set_preferences', {...prefs, spellcheck:false, language:'pt-BR'});
  } else {
    if (prefs.spellcheck !== false) throw Error('spellcheck setting lost');
    await go(B + '/restart', 0.9);
    await go(A + '/restart', 1.25);
    await zoom(0);
    await req('set_preferences', {...prefs, spellcheck:true});
    await go(A + '/reset', 1);
  }
  await req('navigate', {url: A + '/done'});
})().catch(e => window.ownbrowse.request('navigate',{url:A+'/error/'+encodeURIComponent(e.message)}));
"""


def quit_app(proc):
    if proc.poll() is None:
        try:
            script = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
            subprocess.run(["osascript", "-l", "JavaScript", "-e", script], check=True, timeout=4)
            proc.wait(timeout=8)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()


def has_pdf_renderer(pid):
    # A blank application/pdf navigation alone never starts Chromium's PDF process.
    children = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True).stdout.split()
    if not children:
        return False
    args = subprocess.run(["ps", "-p", ",".join(children), "-o", "command="], capture_output=True, text=True).stdout
    return "--pdf-renderer" in args.split()


def fixture_pdf():
    objects = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
               b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Resources<<>>/Contents 4 0 R>>"]
    content = b"0.1 0.85 0.27 rg 0 0 300 300 re f"
    objects.append(b"<</Length %d>>\nstream\n" % len(content) + content + b"\nendstream")
    pdf = b"%PDF-1.4\n"
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf += b"%d 0 obj\n" % i + obj + b"\nendobj\n"
    xref = len(pdf)
    pdf += b"xref\n0 5\n0000000000 65535 f \n"
    pdf += b"".join(b"%010d 00000 n \n" % offset for offset in offsets[1:])
    pdf += b"trailer\n<</Root 1 0 R/Size 5>>\nstartxref\n%d\n%%%%EOF\n" % xref
    return pdf


def run(app):
    events, user_agents = [], {}
    compat = b"""<script>
      const ua = navigator.userAgentData.toJSON();
      fetch('/identity?' + new URLSearchParams({ua:navigator.userAgent,...ua,brands:JSON.stringify(ua.brands)}))
        .then(() => document.title = 'Identity ready');
    </script>"""

    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            events.append(unquote(self.path))
            self.send_response(200)
            path = urlsplit(self.path)
            if path.path == "/compat":
                user_agents["http"] = dict((key.lower(), value) for key, value in self.headers.items())
            if path.path == "/identity":
                user_agents["js"] = dict((key, value[0]) for key, value in parse_qs(path.query).items())
            self.send_header("Content-Type", "application/pdf" if path.path == "/fixture.pdf" else "text/html")
            self.end_headers()
            self.wfile.write(pdf if path.path == "/fixture.pdf" else compat if path.path == "/compat" else b"<script>document.title=location.pathname</script><textarea>fixture</textarea>")
        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-page-tools-") as tmp, \
            http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as first, \
            http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as second:
        root = Path(tmp).resolve()
        home, data, ui = (root / name for name in ("home", "data", "ui"))
        for folder in (home, data, ui):
            folder.mkdir(mode=0o700)
        for server in (first, second):
            threading.Thread(target=server.serve_forever, daemon=True).start()
        a, b = [f"http://127.0.0.1:{s.server_port}" for s in (first, second)]
        pdf = fixture_pdf()
        (ui / "index.html").write_text('<script src="fixture.js" defer></script>')
        env = dict(PATH=os.defpath, HOME=str(home), TMPDIR=tmp, OWNBROWSE_CEF_DATA_DIR=str(data),
                   OWNBROWSE_CEF_UI_DIR=str(ui))
        for phase in (1, 2):
            events.clear()
            (ui / "fixture.js").write_text(f"const PHASE={phase}, A={json.dumps(a)}, B={json.dumps(b)};\n" + DRIVER)
            with (root / "host.log").open("w+") as log:
                proc = subprocess.Popen([app_executable(app)], env=env, stdout=log, stderr=log)
                try:
                    until = time.monotonic() + 30
                    pdf_renderer = False
                    while time.monotonic() < until and proc.poll() is None and not any(
                            path == "/done" or path.startswith("/error/") for path in events):
                        if phase == 1 and "/fixture.pdf" in events and not pdf_renderer:
                            pdf_renderer = has_pdf_renderer(proc.pid)
                        time.sleep(.1)
                finally:
                    quit_app(proc)
                log.seek(0)
                output = log.read()
                assert "/done" in events and proc.returncode == 0, (phase, events, output[-2500:])
                assert "Could not set page spellchecker" not in output, output[-2500:]
                if phase == 1:
                    assert pdf_renderer, "CEF did not launch its PDF renderer for the inline document"
            expected = {a: 1.25, b: .9} if phase == 1 else {b: .9}
            assert json.loads((data / "zoom.json").read_text()) == {"version": 1, "origins": expected}
            chrome = json.loads((data / "chromium/space-1/Preferences").read_text())
            assert chrome.get("browser", {}).get("enable_spellchecking", True) == (phase == 2), chrome.get("browser")
            if phase == 2:
                assert chrome.get("spellcheck", {}).get("dictionaries") == ["pt-BR", "en-US"], chrome.get("spellcheck")
        headers, js = user_agents["http"], user_agents["js"]
        assert headers["user-agent"] == js["ua"] and not re.search(r"CEF|Ownbrowse|Electron", js["ua"], re.I)
        major = re.search(r"Chrome/(\d+)\.", js["ua"])[1]
        brands = dict(re.findall(r'"([^"]+)";v="([^"]+)"', headers["sec-ch-ua"]))
        native_brands = {b["brand"]: b["version"] for b in json.loads(js["brands"])}
        assert native_brands["Chromium"] == major and brands == {**native_brands, "Google Chrome": major}
        assert headers["sec-ch-ua-mobile"] == "?0" and js["mobile"] == "false"
        assert json.loads(headers["sec-ch-ua-platform"]) == js["platform"] == "macOS"
        print("PASS: inline PDF with zero downloads, matching Chromium version in HTTP/JS and the legacy Chrome navigation hint")
        print("PASS: zoom steps and reset, two origins on the same host, private isolation, restart, native spellcheck toggle")


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve(strict=True))
