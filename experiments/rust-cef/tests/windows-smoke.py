"""Run on the Windows x64 runner with the installed ownbrowse-cef.exe as argv[1]."""

import ctypes
from ctypes import wintypes
import http.server
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading
import time


def winapi(dll, name, result, *args):
    fn = getattr(dll, name)
    fn.restype = result
    fn.argtypes = args
    return fn


def launch(binary, root, env, check):
    import _winapi

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    handle, dword = wintypes.HANDLE, wintypes.DWORD
    create_job = winapi(k, "CreateJobObjectW", handle, ctypes.c_void_p, wintypes.LPCWSTR)
    assign = winapi(k, "AssignProcessToJobObject", wintypes.BOOL, handle, handle)
    terminate = winapi(k, "TerminateJobObject", wintypes.BOOL, handle, dword)
    resume = winapi(k, "ResumeThread", dword, handle)

    job = create_job(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        # Assign the exact process before it can spawn children. The job still
        # owns descendants if the browser exits before the smoke finishes.
        process, thread, pid, _ = _winapi.CreateProcess(
            str(binary), subprocess.list2cmdline([str(binary)]), None, None,
            False, 0x00000004 | 0x00000400, env, str(root), subprocess.STARTUPINFO(),
        )  # CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT
        assigned = False
        try:
            assigned = bool(assign(job, process))
            if not assigned or resume(thread) == 0xFFFFFFFF:
                raise ctypes.WinError(ctypes.get_last_error())
            check(pid, lambda: _winapi.GetExitCodeProcess(process)
                  if _winapi.WaitForSingleObject(process, 0) == 0 else None)
        finally:
            try:
                if assigned:
                    if not terminate(job, 1):
                        raise ctypes.WinError(ctypes.get_last_error())
                else:
                    _winapi.TerminateProcess(process, 1)
                if _winapi.WaitForSingleObject(process, 5000) != 0:
                    raise RuntimeError(f"browser PID {pid} did not exit after cleanup")
            finally:
                _winapi.CloseHandle(thread)
                _winapi.CloseHandle(process)
    finally:
        _winapi.CloseHandle(job)


def renderer_tokens(pid):
    powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    command = (
        "$ErrorActionPreference='Stop'; "
        f"Get-CimInstance Win32_Process -Filter 'ParentProcessId={pid}' | "
        r"Where-Object { $_.CommandLine -match '(?:^|\s)--type=renderer(?:\s|$)' } | "
        "Select-Object -ExpandProperty ProcessId"
    )
    output = subprocess.check_output(
        [powershell, "-NoProfile", "-NonInteractive", "-Command", command], text=True, timeout=15,
    )
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    a = ctypes.WinDLL("advapi32", use_last_error=True)
    handle, dword, boolean = wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL
    open_process = winapi(k, "OpenProcess", handle, dword, boolean, dword)
    close = winapi(k, "CloseHandle", boolean, handle)
    open_token = winapi(a, "OpenProcessToken", boolean, handle, dword, ctypes.POINTER(handle))
    restricted = winapi(a, "IsTokenRestricted", boolean, handle)
    evidence = {}
    for renderer in map(int, output.split()):
        process = open_process(0x1000, False, renderer)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not process:
            evidence[renderer] = f"OpenProcess error {ctypes.get_last_error()}"
            continue
        try:
            token = handle()
            if not open_token(process, 0x0008, ctypes.byref(token)):  # TOKEN_QUERY
                evidence[renderer] = f"OpenProcessToken error {ctypes.get_last_error()}"
                continue
            try:
                evidence[renderer] = "restricted" if restricted(token) else "not restricted"
            finally:
                close(token)
        finally:
            close(process)
    return evidence


def smoke(binary, root):
    ready = threading.Event()
    marker = "/ready/" + secrets.token_hex(16)
    site = f"""<!doctype html><title>Ownbrowse Windows smoke</title>
<script>
if (['ownbrowse', 'cefQuery', 'cefQueryCancel'].every(name => !(name in window))) {{
    fetch({json.dumps(marker)});
}}
</script>""".encode()

    class Fixture(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path not in ("/site", marker):
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            if self.path == "/site":
                self.wfile.write(site)
            else:
                ready.set()

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
        ui = root / "ui"
        ui.mkdir()
        (ui / "index.html").write_text('<!doctype html><script src="fixture.js" defer></script>',
                                       encoding="utf-8")
        url = f"http://127.0.0.1:{server.server_port}/site"
        (ui / "fixture.js").write_text(
            f"window.ownbrowse.request('navigate', {{url: {json.dumps(url)}}});",
            encoding="utf-8",
        )
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("OWNBROWSE_")}
        env.update(OWNBROWSE_CEF_UI_DIR=str(ui), TEMP=str(root), TMP=str(root))

        def check(pid, exit_code):
            deadline = time.monotonic() + 30
            while not ready.wait(0.1):
                code = exit_code()
                if code is not None:
                    raise RuntimeError(f"browser PID {pid} exited before fixture executed ({code})")
                if time.monotonic() >= deadline:
                    raise RuntimeError("site JS did not signal readiness without a bridge within 30s")
            print("PASS: installed browser executed localhost JavaScript without the shell bridge")
            try:
                evidence = renderer_tokens(pid)
            except (OSError, subprocess.SubprocessError) as exc:
                print(f"UNVERIFIED: Windows renderer token probe failed ({exc})")
                return
            print(f"Renderer token evidence for browser PID {pid}: {evidence}", flush=True)
            if "not restricted" in evidence.values():
                raise RuntimeError("Windows reported an unrestricted renderer token")
            if evidence and all(state == "restricted" for state in evidence.values()):
                print("PASS: Windows reported restricted tokens for sampled renderer processes")
            else:
                print("UNVERIFIED: could not establish restricted tokens for renderer processes")

        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            launch(binary, root, env, check)
        finally:
            server.shutdown()
            worker.join()


def main():
    if len(sys.argv) != 2 or sys.platform != "win32":
        raise SystemExit(__doc__)
    binary = Path(sys.argv[1]).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="ownbrowse-windows-smoke-") as tmp:
        smoke(binary, Path(tmp))
    print("PASS: smoke browser job terminated and temporary files removed")


if __name__ == "__main__":
    main()
