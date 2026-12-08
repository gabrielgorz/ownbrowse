"""Smoke an already installed amd64 DEB in a disposable Linux VM.

Install the candidate DEB and its dependencies first, then as an unprivileged
user run: xvfb-run -a python3 experiments/rust-cef/tests/linux-smoke.py
The VM must allow Chromium's namespace sandbox. No package installation or
sandbox fallback is attempted here. This samples renderer isolation, not
individual syscall policy or the mapping of pages to renderer PIDs.
"""

import http.server
import os
from pathlib import Path
import platform
import signal
import subprocess
import sys
import tempfile
import threading
import time


PACKAGE = "ownbrowse-cef-experiment"
LAUNCHER = Path("/usr/bin/ownbrowse-cef")
BINARY = Path("/opt/ownbrowse-cef/ownbrowse-cef")
TIMEOUT = 30


def status(pid):
    return dict(line.split(":\t", 1) for line in
                (Path("/proc") / str(pid) / "status").read_text().splitlines()
                if ":\t" in line)


def isolated(renderer, browser):
    return (renderer.get("NoNewPrivs") == "1"
            and renderer.get("Seccomp") == "2"
            and bool(browser.get("NSpid", "").split())
            and len(renderer.get("NSpid", "").split()) > len(browser["NSpid"].split()))


def owned_pids(root, processes):
    # Chromium's Linux zygote can create a new session. Include its process tree.
    owned = {root} | {pid for pid, (_, sid) in processes.items() if sid == root}
    while True:
        children = {pid for pid, (parent, _) in processes.items() if parent in owned}
        if children <= owned:
            return owned.intersection(processes)
        owned.update(children)


def browser_processes(root):
    processes = {}
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal():
            continue
        try:
            state, parent, _, sid, *_ = (proc / "stat").read_text().rsplit(")", 1)[1].split()
            if state not in {"Z", "X"}:
                processes[int(proc.name)] = (int(parent), int(sid))
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue
    return [Path("/proc") / str(pid) for pid in sorted(owned_pids(root, processes))]


def probe(pid):
    browser = status(pid)
    evidence = []
    for proc in browser_processes(pid):
        try:
            # Zygote children can rewrite argv into a single padded process title.
            args = (proc / "cmdline").read_bytes().replace(b"\0", b" ").split()
            renderer = status(proc.name)
            role = "renderer" if b"--type=renderer" in args or renderer.get("Name") == "CrRendererMain" else None
            if role is None and b"--type=zygote" in args:
                # Forked workers can retain zygote argv and comm. Select children
                # in a new namespace below a zygote that is itself namespaced.
                parent = Path("/proc") / renderer["PPid"]
                parent_args = (parent / "cmdline").read_bytes().replace(b"\0", b" ").split()
                parent_depth = len(status(parent.name).get("NSpid", "").split())
                if (b"--type=zygote" in parent_args
                        and parent_depth > len(browser.get("NSpid", "").split())
                        and len(renderer.get("NSpid", "").split()) > parent_depth):
                    role = "nested-zygote-worker"
            if role is None:
                continue
            # Chromium can make the renderer non-dumpable, hiding ns symlinks.
            # NSpid still exposes nesting relative to the same procfs mount.
            try:
                distinct = proc.joinpath("ns/pid").readlink() != Path(f"/proc/{pid}/ns/pid").readlink()
            except PermissionError:
                distinct = None
            evidence.append({
                "pid": proc.name, "role": role, "NSpid": renderer.get("NSpid"),
                "NoNewPrivs": renderer.get("NoNewPrivs"), "Seccomp": renderer.get("Seccomp"),
                "distinct_pid_namespace": distinct,
                "ok": isolated(renderer, browser) and distinct is not False
                and not any(arg.split(b"=", 1)[0].lower() == b"--no-sandbox" for arg in args),
            })
        except (FileNotFoundError, ProcessLookupError):
            continue
    return browser.get("NSpid"), evidence


def process_summary(pid):
    for proc in browser_processes(pid):
        try:
            p = status(proc.name)
            args = (proc / "cmdline").read_bytes().replace(b"\0", b" ").split()
            kinds = [arg.decode(errors="replace") for arg in args if arg.startswith(b"--type=")]
            print(f"candidate PID={proc.name} Name={p.get('Name')} PPid={p.get('PPid')} NSpid={p.get('NSpid')} "
                  f"Seccomp={p.get('Seccomp')} NoNewPrivs={p.get('NoNewPrivs')} types={kinds}", flush=True)
        except OSError as error:
            print(f"candidate PID={proc.name} could not be inspected ({error.strerror})", flush=True)


def stop(proc):
    # Capture zygote descendants before shutdown can reparent them.
    known = {int(child.name) for child in browser_processes(proc.pid)}
    for sig in (signal.SIGTERM, signal.SIGKILL):
        known.update(int(child.name) for child in browser_processes(proc.pid))
        for pid in sorted(known, key=lambda child: child == proc.pid):
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            proc.poll()
            known = {pid for pid in known if process_live(pid)}
            if not known and not browser_processes(proc.pid):
                proc.wait(timeout=2)
                return
            time.sleep(0.05)
    raise RuntimeError("live smoke processes remain in the browser session")


def process_live(pid):
    try:
        state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
        return state not in {"Z", "X"}
    except (FileNotFoundError, ProcessLookupError):
        return False


def smoke(root, launcher=LAUNCHER):
    ready = threading.Event()

    class Fixture(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path not in {"/site", "/ready"}:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            if self.path == "/site":
                self.wfile.write(b"""<!doctype html><title>Ownbrowse Linux smoke</title>
<script>
if (typeof ownbrowse === 'undefined' && typeof cefQuery === 'undefined') {
    fetch('/ready');
}
</script>""")
            else:
                ready.set()

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        ui = root / "ui"
        ui.mkdir()
        (ui / "index.html").write_text('<!doctype html><script src="fixture.js" defer></script>')
        (ui / "fixture.js").write_text(
            "window.ownbrowse.request('navigate', "
            f"{{url: 'http://127.0.0.1:{server.server_port}/site'}});"
        )
        env = {name: os.environ[name] for name in ("DISPLAY", "XAUTHORITY") if name in os.environ}
        env.update(HOME=str(root), TMPDIR=str(root), OWNBROWSE_CEF_UI_DIR=str(ui),
                   XDG_CONFIG_HOME=str(root / "config"), XDG_DATA_HOME=str(root / "data"),
                   XDG_CACHE_HOME=str(root / "cache"), XDG_STATE_HOME=str(root / "state"),
                   PATH="/usr/bin:/bin")
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with (root / "host.log").open("w+b") as log:
                proc = subprocess.Popen([launcher], cwd=root, env=env, start_new_session=True,
                                        stdin=subprocess.DEVNULL, stdout=log, stderr=log)
                try:
                    deadline = time.monotonic() + TIMEOUT
                    while not ready.wait(0.1):
                        if proc.poll() is not None:
                            raise RuntimeError(f"browser exited before fixture ran ({proc.returncode})")
                        if time.monotonic() >= deadline:
                            raise RuntimeError(f"fixture did not signal readiness within {TIMEOUT}s")
                    browser_ns, renderers = probe(proc.pid)
                    print(f"browser NSpid={browser_ns}, sandbox workers={renderers}", flush=True)
                    if not renderers or not all(renderer["ok"] for renderer in renderers):
                        process_summary(proc.pid)
                        raise RuntimeError("sandbox worker evidence missing or insufficient")
                finally:
                    try:
                        stop(proc)
                    finally:
                        log.seek(max(0, log.seek(0, os.SEEK_END) - 4096))
                        print(log.read().decode(errors="replace"), file=sys.stderr, end="")
                        for cef_log in root.glob("ownbrowse-cef-*/cef.log"):
                            with cef_log.open("rb") as output:
                                output.seek(max(0, output.seek(0, os.SEEK_END) - 4096))
                                print(output.read().decode(errors="replace"), file=sys.stderr, end="")
        finally:
            server.shutdown()
            worker.join()


def main():
    args = sys.argv[1:]
    if args and not (args == ["--stable-deb"] or len(args) == 2 and args[0] == "--appimage"):
        raise SystemExit("Usage: linux-smoke.py [--stable-deb | --appimage INSTALLED_FILE]")
    if platform.system() != "Linux" or platform.machine() != "x86_64" or os.geteuid() == 0:
        raise SystemExit("Run as an unprivileged user on native Linux x86_64")
    if args and args[0] == "--appimage":
        launcher = Path(args[1]).resolve(strict=True)
        if launcher.suffix != ".AppImage" or not launcher.is_file() or not os.access(launcher, os.X_OK):
            raise SystemExit("Install the executable AppImage before running the smoke")
        product = "AppImage"
    else:
        name, launcher, binary = ("ownbrowse", Path("/usr/bin/ownbrowse"), Path("/opt/ownbrowse/ownbrowse")) if args else (PACKAGE, LAUNCHER, BINARY)
        package = subprocess.check_output(
            ["/usr/bin/dpkg-query", "-W", "-f=${Status} ${Architecture}", name], text=True, timeout=5,
        )
        if package != "install ok installed amd64" or launcher.resolve() != binary or not binary.is_file():
            raise SystemExit("Install the candidate amd64 DEB before running the smoke")
        product = "DEB"
    if not os.environ.get("DISPLAY"):
        raise SystemExit("Run under xvfb-run -a or a disposable X11 session")
    with tempfile.TemporaryDirectory(prefix="ownbrowse-linux-smoke-") as tmp:
        smoke(Path(tmp), launcher)
    print(f"PASS: installed {product}, localhost fixture, sandboxed Chromium workers, and cleanup")


if __name__ == "__main__":
    main()
