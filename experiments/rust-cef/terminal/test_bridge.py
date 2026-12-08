import json
import os
import re
import select
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

import bridge


class FakePTY:
    def __init__(self, shell, cols, rows):
        self.fd, self.writer = os.pipe()
        self.calls = [("open", shell, cols, rows)]

    def write(self, data):
        self.calls.append(("write", data))

    def resize(self, cols, rows):
        self.calls.append(("resize", cols, rows))

    def poll(self):
        return None

    def close(self):
        self.calls.append(("close",))
        os.close(self.fd)
        os.close(self.writer)


class ProtocolTest(unittest.TestCase):
    def run_bridge(self, wire):
        opened = []
        events = []

        def spawn(*args):
            opened.append(FakePTY(*args))
            return opened[-1]

        reader, writer = os.pipe()
        with os.fdopen(reader, "rb") as stream, os.fdopen(writer, "wb") as sender:
            sender.write(wire)
            sender.close()
            result = bridge.run(stream.fileno(), events.append, "/bin/sh", spawn)
        return result, events, [session.calls for session in opened]

    def test_open_write_resize_close(self):
        result, events, calls = self.run_bridge(
            b'{"type":"open","cols":80,"rows":24}\n'
            b'{"type":"write","data":"hello"}\n'
            b'{"type":"resize","cols":100,"rows":40}\n'
            b'{"type":"close"}\n{"type":"write","data":"ignored"}\n'
        )
        self.assertEqual(result, 0)
        self.assertEqual(events, [{"type": "ready"}])
        self.assertEqual(calls, [[("open", "/bin/sh", 80, 24), ("write", b"hello"),
                                  ("resize", 100, 40), ("close",)]])

    def test_eof_closes_open_pty(self):
        self.assertEqual(self.run_bridge(b'{"type":"open","cols":80,"rows":24}\n')[2],
                         [[("open", "/bin/sh", 80, 24), ("close",)]])

    def test_rejects_invalid_frames_without_spawning(self):
        for wire in (
            b'{"type":"open","cols":80,"rows":24,"shell":"/bin/sh"}\n',
            b'{"type":"open","cols":80,"rows":true}\n',
            b'{"type":"open","cols":501,"rows":24}\n',
            b'{"type":"open","rows":24,"rows":25,"cols":80}\n',
            b'{"type":"open","cols":80,"rows":24}',
            b'{"type":"write","data":"before open"}\n',
            b'{"type":"exec","data":"anything"}\n',
            b'\xff\n',
        ):
            with self.subTest(wire=wire):
                self.assertEqual(self.run_bridge(wire),
                                 (1, [{"type": "error", "code": "protocol"}], []))

    def test_limits(self):
        for frame in (
            b"x" * (bridge.MAX_FRAME + 1),
            b'{"type":"write","data":"' + b"x" * (bridge.MAX_INPUT + 1) + b'"}',
            b'{"type":"write","data":"\\udfff"}',
        ):
            with self.subTest(length=len(frame)):
                with self.assertRaises(ValueError):
                    bridge.decode(frame)

    def test_duplicate_open_closes_original_pty(self):
        wire = b'{"type":"open","cols":80,"rows":24}\n'
        result, events, calls = self.run_bridge(wire * 2)
        self.assertEqual(result, 1)
        self.assertEqual(events, [{"type": "ready"}, {"type": "error", "code": "protocol"}])
        self.assertEqual(calls, [[("open", "/bin/sh", 80, 24), ("close",)]])


class SmokeTest(unittest.TestCase):
    def launch(self, home, shell="/bin/sh", *args):
        return subprocess.Popen(
            [sys.executable, "-I", "-S", "-u", str(Path(__file__).with_name("bridge.py")), shell, *args],
            cwd=home, env={"HOME": home, "PATH": "/usr/bin:/bin", "LC_ALL": "C"},
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )

    def test_synthetic_interactive_shell(self):
        with tempfile.TemporaryDirectory() as home, self.launch(home) as proc:
            proc.stdin.write(
                b'{"type":"open","cols":80,"rows":24}\n'
                b'{"type":"resize","cols":100,"rows":40}\n'
                + json.dumps({"type": "write", "data": "printf 'fixture-%s\\n' ok; stty size; exit 7\r"}).encode()
                + b"\n"
            )
            proc.stdin.flush()
            try:
                self.assertEqual(proc.wait(timeout=5), 0)
            finally:
                if proc.poll() is None:
                    proc.kill()
            events = list(map(json.loads, proc.stdout))
            self.assertEqual(events[0], {"type": "ready"})
            self.assertEqual(events[-1], {"type": "exit", "code": 7, "signal": None})
            output = "".join(event.get("data", "") for event in events)
            self.assertIn("fixture-ok", output)
            self.assertIn("40 100", output)
            self.assertEqual(proc.stderr.read(), b"")

    def test_exec_preserves_argv_boundaries_and_cwd(self):
        with tempfile.TemporaryDirectory() as home:
            script = Path(home, "fixture")
            script.write_text('#!/bin/sh\nprintf "ARG=<%s>\\n" "$@"\npwd -P\nexit 17\n')
            script.chmod(0o700)
            with self.launch(home, str(script), "", "a b", "$(literal);!", 'quote"') as proc:
                proc.stdin.write(b'{"type":"open","cols":80,"rows":24}\n')
                proc.stdin.flush()
                try:
                    proc.wait(timeout=5)
                finally:
                    if proc.poll() is None:
                        proc.kill()
                events = list(map(json.loads, proc.stdout))
                data = "".join(e.get("data", "") for e in events)
                self.assertIn('ARG=<>\r\nARG=<a b>\r\nARG=<$(literal);!>\r\nARG=<quote">\r\n', data)
                self.assertIn(str(Path(home).resolve()), data)
                self.assertEqual(events[-1]["code"], 17)

    def test_close_and_eof_reap_the_live_shell(self):
        start = b'{"type":"open","cols":80,"rows":24}\n'
        identify = json.dumps({"type": "write", "data": "printf 'fixture-pid=%s\\n' $$\r"}).encode()
        with tempfile.TemporaryDirectory() as home:
            for end in (b'', b'{"type":"close"}\n'):
                with self.subTest(end=end), self.launch(home) as proc:
                    try:
                        proc.stdin.write(start + identify + b"\n")
                        proc.stdin.flush()
                        deadline = time.monotonic() + 5
                        wire = bytearray()
                        match = None
                        while not match and time.monotonic() < deadline:
                            if not select.select([proc.stdout], [], [], max(0, deadline - time.monotonic()))[0]:
                                break
                            chunk = os.read(proc.stdout.fileno(), 4096)
                            if not chunk:
                                break
                            wire.extend(chunk)
                            match = re.search(rb"fixture-pid=([1-9][0-9]*)", wire)
                        self.assertIsNotNone(match, wire)
                        pid = int(match[1])
                        os.kill(pid, 0)
                        out, err = proc.communicate(end, timeout=5)
                        self.assertEqual(proc.returncode, 0)
                        self.assertEqual(list(map(json.loads, (wire + out).splitlines()))[0], {"type": "ready"})
                        self.assertEqual(err, b"")
                        with self.assertRaises(ProcessLookupError):
                            os.kill(pid, 0)
                    finally:
                        if proc.poll() is None:
                            proc.terminate()

    def test_rejects_relative_shell_and_oversized_line(self):
        with tempfile.TemporaryDirectory() as home:
            for shell, wire, code in (
                ("sh", b"", "shell"),
                ("/bin/sh", b"x" * (bridge.MAX_FRAME + 1), "protocol"),
            ):
                with self.subTest(code=code), self.launch(home, shell) as proc:
                    out, err = proc.communicate(wire, timeout=5)
                    self.assertEqual(proc.returncode, 1)
                    self.assertEqual(list(map(json.loads, out.splitlines())), [{"type": "error", "code": code}])
                    self.assertEqual(err, b"")
