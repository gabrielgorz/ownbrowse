"""Check product settings against an offline, temporary profile and loopback site."""
from macos_bundle import app_executable
import http.server
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

UA = "Mozilla/5.0 Ownbrowse Product Settings Fixture/1.0"
LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="19" height="23"><rect width="19" height="23"/></svg>'

DRIVER = r"""
(async () => {
  const get = id => document.getElementById(id);
  const req = (action, fields={}) => window.ownbrowse.request(action, fields);
  const wait = async (check, label) => {
    for (let i = 0; i < 120; i++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    throw Error(label);
  };
  await wait(() => !get('settings-fields').disabled, 'preferences unavailable');
  const prefs = await req('preferences');
  if (prefs.user_agent !== UA) throw Error('custom UA not loaded');
  if (get('welcome-actions').hidden || get('address').value !== '') throw Error('initial page is not Welcome');
  const logo = get('sidebar-logo');
  await wait(() => logo.naturalWidth === 19 && !logo.hidden, 'custom SVG did not display');
  if (get('quick-links').children.length !== 8 || get('quick-links').children[7].textContent !== '<Fixture 8>')
    throw Error('quick links missing or not literal');
  get('new-tab').click();
  await wait(async () => {
    const s = await req('state');
    return s.navigation[s.tab].title === 'Fixture /home';
  }, 'new tab did not open home');
  const before = await req('state');
  await req('set_tab_pinned', {tab: before.tab, pinned: true});
  await wait(() => get('pinned-tabs').children[0]?.dataset.caption === 'Fixture /home', 'pinned caption missing');
  if (getComputedStyle(get('pinned-tabs')).gridTemplateColumns.split(' ').length !== 1) throw Error('list view missing');
  get('settings').click();
  get('pref-theme').value = 'light';
  get('pref-show-logo').checked = false;
  get('settings-form').requestSubmit();
  await wait(() => document.documentElement.dataset.theme === 'light' && logo.hidden, 'theme/logo settings did not apply');
  get('quick-links').children[7].click();
  await wait(async () => {
    const s = await req('state');
    return s.navigation[s.tab].title === 'Fixture /quick-8';
  }, 'quick link did not open a new tab');
  const after = await req('state');
  if (after.navigation.length !== before.navigation.length + 1) throw Error('quick link did not create one tab');
  get('help-welcome').click();
  await wait(() => !get('welcome-actions').hidden && get('address').value === '', 'explicit Welcome missing');
  await req('navigate', {url: BASE + '/typed'});
  await wait(async () => {
    const s = await req('state');
    return s.navigation[s.tab].title === 'Fixture /typed';
  }, 'navigation from a new empty tab did not load');
  get('settings').click();
  get('pref-theme').value = 'system';
  get('settings-form').requestSubmit();
  await wait(() => document.documentElement.dataset.theme === 'system', 'system theme not applied');
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  await req('navigate', {url: BASE + '/system?theme=' + system});
  await wait(async () => {
    const s = await req('state');
    return s.navigation[s.tab].title === 'Fixture /system';
  }, 'system theme fixture did not load');
  await req('navigate', {url: BASE + '/passed'});
})().catch(e => window.ownbrowse.request('navigate', {url: BASE + '/failed?error=' + encodeURIComponent(e.message)}));
"""

PAGE = b"""<!doctype html><meta charset=utf-8><script>
const media = matchMedia('(prefers-color-scheme: dark)');
function sample(path) {
  fetch(path + '?' + new URLSearchParams({
    page: location.pathname, theme: media.matches ? 'dark' : 'light', ua: navigator.userAgent
  }));
}
sample('/first-script');
media.addEventListener('change', () => sample('/theme-change'));
document.title = 'Fixture ' + location.pathname;
</script><img src=/subresource alt="">
"""


def run(app):
    done, requests, samples, errors = threading.Event(), {}, {}, []
    class Site(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            url = urlsplit(self.path)
            requests.setdefault(url.path, []).append(dict((k.lower(), v) for k, v in self.headers.items()))
            fields = {k: v[0] for k, v in parse_qs(url.query).items()}
            if url.path in ("/first-script", "/theme-change"):
                samples.setdefault((fields["page"], url.path), []).append(fields)
            if url.path == "/system":
                samples["system"] = fields["theme"]
            if url.path == "/failed":
                errors.append(fields)
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if url.path.startswith(("/home", "/quick-", "/typed", "/system")):
                self.wfile.write(PAGE)
            if url.path in ("/passed", "/failed"):
                done.set()

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory(prefix="ownbrowse-product-settings-") as tmp,             http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site) as server:
        root = Path(tmp).resolve()
        base = f"http://127.0.0.1:{server.server_port}"
        home, profile, ui = (root / part for part in ("home", "data", "ui"))
        for folder in (home, profile, ui):
            folder.mkdir(mode=0o700)
        (profile / ".ownbrowse-cef-data-v1").write_text("ownbrowse-cef-data-v1\n")
        config = profile / "agent/cef-config"
        config.mkdir(parents=True, mode=0o700)
        (config / "logo.svg").write_text(LOGO)
        (config / "settings.json").write_text(json.dumps({
            "theme": "dark", "home": base + "/home", "check_updates": False,
            "favorites_view": "list", "user_agent": UA, "show_logo": True,
            "quick_links": [dict(title=f"<Fixture {n}>", url=f"{base}/quick-{n}") for n in range(1, 9)],
        }))
        resources = app / "Contents/Resources/ui"
        for name in ("shell.js", "style.css", "customization.js"):
            shutil.copy2(resources / name, ui / name)
        html = (resources / "index.html").read_text().replace("</head>", '<script defer src="fixture.js"></script></head>')
        (ui / "index.html").write_text(html)
        (ui / "fixture.js").write_text(f"const BASE={json.dumps(base)}, UA={json.dumps(UA)};\n" + DRIVER)
        env = dict(PATH=os.defpath, HOME=str(home), TMPDIR=tmp,
                   OWNBROWSE_CEF_DATA_DIR=str(profile), OWNBROWSE_CEF_UI_DIR=str(ui))
        worker = threading.Thread(target=server.serve_forever)
        worker.start()
        with (root / "host.log").open("w+") as log:
            proc = subprocess.Popen([app_executable(app)], env=env, stdout=log, stderr=log, start_new_session=True)
            try:
                deadline = time.monotonic() + 22
                while proc.poll() is None and time.monotonic() < deadline and not done.wait(0.2):
                    pass
                assert done.is_set() and not errors, (proc.poll(), errors, list(requests),
                                                     (root / "host.log").read_text(errors="replace")[-3000:])
                print("First page samples:", samples, flush=True)
                for page, theme in [("/home", "dark"), ("/quick-8", "light"), ("/typed", "light"),
                                    ("/system", samples["system"])]:
                    headers = requests[page][0]
                    assert headers.get("user-agent") == UA, (page, headers)
                    assert headers.get("sec-ch-prefers-color-scheme") == theme, (page, headers)
                    assert not any(k.startswith("sec-ch-ua") for k in headers), (page, headers)
                    first = samples[(page, "/first-script")][0]
                    assert first["ua"] == UA and first["theme"] == theme, first
                assert any(row["theme"] == "light" for row in samples[("/home", "/theme-change")]), samples
                assert len(requests["/subresource"]) >= 2
                for headers in requests["/subresource"]:
                    assert "sec-ch-prefers-color-scheme" not in headers, headers
                    assert headers.get("user-agent") == UA and not any(k.startswith("sec-ch-ua") for k in headers), headers
                assert {path for path in requests if path.startswith("/quick-")} == {"/quick-8"}
            finally:
                try:
                    if proc.poll() is None:
                        script = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
                        subprocess.run(["osascript", "-l", "JavaScript", "-e", script], check=True, timeout=4)
                        proc.wait(timeout=4)
                except (subprocess.SubprocessError, OSError):
                    pass
                finally:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    proc.wait()
                    server.shutdown()
                    worker.join()
    print("PASS: local Welcome, home, eight quick links, list pins, logo, initial/live site theme, HTTP/JS UA")


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve())
