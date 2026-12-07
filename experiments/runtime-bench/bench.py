#!/usr/bin/env python3
"""Darwin/Linux local fixture benchmark. No personal profiles or public pages."""
import argparse
import http.server
import json
import os
import pathlib
import statistics
import subprocess
import tempfile
import threading
import time
import urllib.parse

HERE = pathlib.Path(__file__).resolve().parent
FIXTURE = (HERE / "fixture.html").read_bytes()


def percentile(values, n):
    return sorted(values)[max(0, (len(values) * n + 99) // 100 - 1)]


def rss_tree(pid):
    table = [tuple(map(int, line.split())) for line in subprocess.check_output(
        ["ps", "-axo", "pid=,ppid=,rss="], text=True).splitlines()]
    seen = {pid}
    while True:
        expanded = seen | {child for child, parent, _ in table if parent in seen}
        if expanded == seen:
            return sum(rss for child, _, rss in table if child in seen) / 1024
        seen = expanded


class Fixture(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path)
        token = urllib.parse.parse_qs(path.query).get("id", [""])[0]
        if token != self.server.token:
            self.send_error(404)
        elif path.path == "/":
            if self.server.request_ms is None:
                self.server.request_ms = (time.perf_counter() - self.server.started) * 1000
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(FIXTURE)
        elif path.path == "/ready":
            self.server.ready_ms = (time.perf_counter() - self.server.started) * 1000
            self.send_response(204)
            self.end_headers()
        else:
            self.send_error(404)

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path)
        if path.path != "/layout" or path.query != "id=" + self.server.token:
            return self.send_error(404)
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 < length < 2048:
            return self.send_error(400)
        report = json.loads(self.rfile.read(length))
        if set(report["positions"]) != {150, 220} or len(report["samples"]) != 30:
            self.server.layout = False
        else:
            self.server.layout = report["samples"]
        self.send_response(204)
        self.end_headers()


def stop(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=4)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=3)


def browser(name, exe, server, repeat, cef_flags, timeout):
    with tempfile.TemporaryDirectory(prefix="ownbrowse-runtime-bench-") as root:
        root = pathlib.Path(root)
        for part in ("profile", "home", "tmp"):
            (root / part).mkdir()
        server.token = str(time.monotonic_ns())
        server.ready_ms = None
        server.request_ms = None
        server.layout = None
        url = f"http://127.0.0.1:{server.server_port}/?id={server.token}"
        env = dict(os.environ, HOME=str(root / "home"), CFFIXED_USER_HOME=str(root / "home"),
                   TMPDIR=str(root / "tmp"), XDG_CONFIG_HOME=str(root / "profile"),
                   BENCH_URL=url, BENCH_PROFILE=str(root / "profile"))
        if name.startswith("cef"):
            args = [f"--url={url}", f"--cache-path={root / 'profile'}",
                    "--disable-background-networking", "--disable-quic",
                    "--proxy-server=http://127.0.0.1:1", *cef_flags]
        elif name == "servo":
            args = [f"--config-dir={root / 'profile'}", "--temporary-storage", "--screen-size=900x640", url]
        else:
            args = [str(HERE / "electron-baseline.cjs")]
        with (root / "log").open("w") as log:
            server.started = time.perf_counter()
            proc = subprocess.Popen([exe, *args], cwd=root, env=env, stdout=log, stderr=log,
                                    start_new_session=True)
            try:
                deadline = time.monotonic() + timeout
                while server.layout is None and time.monotonic() < deadline and proc.poll() is None:
                    time.sleep(.02)
                if server.ready_ms is None or server.request_ms is None or not server.layout:
                    raise RuntimeError(f"{name} trial {repeat}: no fixture signal; " +
                                       (root / "log").read_text(errors="replace")[-1000:])
                return {"spawn_to_signal_ms": server.ready_ms, "spawn_to_request_ms": server.request_ms,
                        "request_to_signal_ms": server.ready_ms - server.request_ms,
                        "layout_ms": server.layout, "rss_mib": rss_tree(proc.pid)}
            finally:
                stop(proc)


def native(exe):
    with tempfile.TemporaryDirectory(prefix="ownbrowse-own-engine-") as root:
        output = pathlib.Path(root) / "page.ppm"
        start = time.perf_counter()
        with subprocess.Popen([exe, str(output)], stdout=subprocess.PIPE, text=True) as proc:
            ready = proc.stdout.readline()
            then = time.perf_counter()
            rest, _ = proc.communicate(timeout=5)
            if proc.returncode or not ready.startswith("READY ") or not rest.startswith("LAYOUT "):
                raise RuntimeError(f"Rust subset failed: {ready} {rest}")
        assert output.read_bytes().startswith(b"P6\n900 640\n255\n")
        if os.uname().sysname == "Darwin":
            metrics = subprocess.run(["/usr/bin/time", "-l", exe, str(output)], capture_output=True, text=True)
            peak = next((int(line.split()[0]) / 2**20 for line in metrics.stderr.splitlines()
                         if "maximum resident set size" in line), None)
        else:
            peak = None
        return {"spawn_to_signal_ms": (then - start) * 1000, "layout_ms": json.loads(rest[7:]),
                "engine_ready_ms": float(ready[6:]), "peak_rss_mib_separate_run": peak}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    candidates = ("electron", "cef", "cef-cpp", "cef-rust", "servo", "native")
    for name in candidates:
        parser.add_argument("--" + name)
    parser.add_argument("--cef-flag", action="append", default=[], help="repeat; same options for each CEF host")
    parser.add_argument("--repeat", type=int, default=5)
    parser.add_argument("--timeout", type=float, default=12, help="seconds per browser trial")
    parser.add_argument("--output", type=pathlib.Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.timeout <= 120:
        parser.error("timeout must be 1–120 seconds")
    if not 1 <= args.repeat <= 30:
        parser.error("repeat must be 1–30")
    runners = [(name, getattr(args, name.replace("-", "_"))) for name in candidates
               if getattr(args, name.replace("-", "_"))]
    if not runners:
        parser.error("provide at least one executable")
    dataset, failures = {name: [] for name, _ in runners}, {}
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            for repeat in range(args.repeat):
                order = runners if repeat % 2 == 0 else reversed(runners)
                for name, exe in order:
                    if name in failures:
                        continue
                    try:
                        dataset[name].append(native(exe) if name == "native" else
                                             browser(name, exe, server, repeat, args.cef_flag, args.timeout))
                    except RuntimeError as exc:
                        failures[name] = str(exc)
        finally:
            server.shutdown()
    for name, trials in dataset.items():
        if trials:
            start = [t["spawn_to_signal_ms"] for t in trials]
            layout = [x for t in trials for x in t["layout_ms"]]
            memory = [t.get("rss_mib", t.get("peak_rss_mib_separate_run")) for t in trials]
            memory = [m for m in memory if m is not None]
            print(f"{name}: n={len(start)}, start p50/p95={statistics.median(start):.1f}/{percentile(start,95):.1f} ms, "
                  f"layout p50/p95={statistics.median(layout):.2f}/{percentile(layout,95):.2f} ms, "
                  f"RSS p50={statistics.median(memory):.1f} MiB" if memory else f"{name}: n={len(start)}", flush=True)
        if name in failures:
            print(failures[name], flush=True)
    args.output.write_text(json.dumps({"order": "alternating", "cef_flags": args.cef_flag,
                                       "trials": dataset, "failures": failures}, indent=2) + "\n")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
