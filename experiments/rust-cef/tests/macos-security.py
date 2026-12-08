"""Verify approval settings, sealed tampering and private/clone denial using CEF."""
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
  const $ = id => document.getElementById(id);
  const api = window.ownbrowse.request;
  const visit = path => api("navigate", {url: BASE + path});
  const wait = async (check, label) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise(done => setTimeout(done, 80));
    }
    throw Error(label);
  };
  const read = async () => (await api("security_read", {})).require_approval;
  const refused = async (action, payload) => {
    try { await api(action, payload); } catch { return true; }
    return false;
  };
  const security = $("security"), fields = $("security-fields"), lock = $("security-require-approval");
  const save = async required => {
    lock.checked = required;
    $("security-form").requestSubmit();
    await wait(async () => !fields.disabled && await read() === required, "security save");
  };
  await wait(() => !$("settings").disabled, "settings");
  $("settings").click();
  security.open = true;
  await wait(() => !fields.disabled && !lock.checked, "fresh profile should default to automatic");
  await save(true);
  if (!await refused("security_save", {require_approval: "false"})) throw Error("accepted non-boolean");
  await save(false);
  await visit("/tamper");
  await wait(read, "modified seal should require explicit approval");
  security.open = false;
  await new Promise(done => setTimeout(done, 100));
  security.open = true;
  await wait(() => !fields.disabled && lock.checked, "UI missed tampered seal");
  await save(true);

  let cloneDenied = false;
  window.addEventListener("message", event => {
    if (event.origin === "ownbrowse://interface"
        && event.source === $("custom-navigation").querySelector("iframe")?.contentWindow
        && event.data === "security-denied") cloneDenied = true;
  });
  await api("customize", {op:"clone"});
  await visit("/clone");
  await wait(() => cloneDenied, "clone unexpectedly had access or did not load");
  if (!await read()) throw Error("clone changed security");

  await api("new_private_tab", {});
  await wait(() => !$("private-indicator").hidden && security.hidden, "private UI");
  if (!await refused("security_read", {}) || !await refused("security_save", {require_approval:false}))
    throw Error("private security access");
  await visit("/passed");
})().catch(error => window.ownbrowse.request("navigate", {url: BASE + "/failed/" + encodeURIComponent(error.message)}));
"""

CLONE = r"""
(async () => {
  if (typeof window.ownbrowse !== "undefined" || typeof window.cefQuery !== "undefined") return;
  for (const op of ["security_read", "security_save"]) {
    let denied = false;
    try { await ownbrowseNav.request(op, {require_approval:false}); } catch { denied = true; }
    if (!denied) return;
  }
  parent.postMessage("security-denied", "*");
})();
"""


def run(app):
    done, outcome = threading.Event(), []
    with tempfile.TemporaryDirectory(prefix="ownbrowse-security-") as tmp:
        root = Path(tmp).resolve()
        home, ui, data = (root / name for name in ("home", "ui", "profile"))
        for folder in (home, ui, data):
            folder.mkdir(mode=0o700)

        class Fixture(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/tamper":
                    path = data / "security.json"
                    payload = json.loads(path.read_text())
                    payload["tag"][0] ^= 1
                    path.write_text(json.dumps(payload))
                if self.path == "/clone":
                    folder = data / "agent/cef-config/interface"
                    (folder / "index.html").write_text('<!doctype html><script defer src="nav.js"></script><script defer src="shell.js"></script>')
                    (folder / "shell.js").write_text(CLONE)
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(b"<title>Security fixture</title>")
                if self.path == "/passed" or self.path.startswith("/failed/"):
                    outcome.append(unquote(self.path))
                    done.set()

            def log_message(self, *args):
                pass

        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
            resources = app / "Contents/Resources/ui"
            for asset in ("shell.js", "style.css", "customization.js"):
                shutil.copyfile(resources / asset, ui / asset)
            html = (resources / "index.html").read_text().replace("</head>", '<script defer src="fixture.js"></script></head>')
            (ui / "index.html").write_text(html)
            (ui / "fixture.js").write_text(f'const BASE = "http://127.0.0.1:{server.server_port}";\n' + DRIVER)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            env = dict(PATH=os.defpath, HOME=str(home), TMPDIR=tmp,
                       OWNBROWSE_CEF_DATA_DIR=str(data), OWNBROWSE_CEF_UI_DIR=str(ui))
            with (root / "host.log").open("w+") as log:
                proc = subprocess.Popen([app / "Contents/MacOS/ownbrowse-cef"], env=env, stdout=log, stderr=log)
                try:
                    assert done.wait(45) and outcome == ["/passed"], (outcome, (root / "host.log").read_text()[-2400:])
                    assert json.loads((data / "security.json").read_text())["requireApproval"] is True
                finally:
                    if proc.poll() is None:
                        terminate = f"ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier({proc.pid}).terminate"
                        try:
                            subprocess.run(["osascript", "-l", "JavaScript", "-e", terminate], check=True, timeout=5)
                            proc.wait(timeout=6)
                        finally:
                            if proc.poll() is None:
                                proc.kill()
                                proc.wait()
                    server.shutdown()
                assert proc.returncode == 0, proc.returncode
    print("PASS: CEF security UI, both policies, seal tampering, clone and private refusal")


if __name__ == "__main__":
    if sys.platform != "darwin" or len(sys.argv) != 2:
        sys.exit("Usage: python3 macos-security.py /path/to/ownbrowse-cef.app")
    run(Path(sys.argv[1]).resolve(strict=True))
