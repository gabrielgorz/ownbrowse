"""One explicitly selected local shell over a private stdio pipe."""

import codecs
import errno
import fcntl
import struct
import json
import os
import pty
import select
import signal
import sys
import termios
import time

MAX_FRAME = 65536
MAX_INPUT = 8192
CHUNK = 4096
FIELDS = {
    "open": {"type", "cols", "rows"},
    "write": {"type", "data"},
    "resize": {"type", "cols", "rows"},
    "close": {"type"},
}


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("duplicate field")
    return obj


def decode(frame):
    if len(frame) > MAX_FRAME:
        raise ValueError("frame too long")
    msg = json.loads(frame.decode("utf-8"), object_pairs_hook=unique_object)
    if type(msg) is not dict or type(msg.get("type")) is not str or FIELDS.get(msg["type"]) != msg.keys():
        raise ValueError("unexpected fields")
    kind = msg["type"]
    if kind in ("open", "resize"):
        cols, rows = msg["cols"], msg["rows"]
        if type(cols) is not int or type(rows) is not int or not (2 <= cols <= 500 and 1 <= rows <= 300):
            raise ValueError("invalid size")
        return kind, (cols, rows)
    if kind == "write":
        data = msg["data"]
        if type(data) is not str:
            raise ValueError("invalid input")
        data = data.encode("utf-8")
        if len(data) > MAX_INPUT:
            raise ValueError("input too long")
        return kind, (data,)
    return kind, ()


def write_all(fd, data):
    deadline = time.monotonic() + 1
    while data:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([], [fd], [], remaining)[1]:
            raise TimeoutError("pipe or PTY not draining")
        try:
            data = data[os.write(fd, data):]
        except BlockingIOError:
            continue


class LocalPTY:
    def __init__(self, argv, cols, rows):
        env = {k: v for k, v in os.environ.items() if not k.startswith(("OWNBROWSE_", "ELECTRON_"))}
        env.update(TERM="xterm-256color", COLORTERM="truecolor", TERM_PROGRAM="Ownbrowse")
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            try:
                os.execve(argv[0], argv, env)
            except OSError:
                os._exit(127)
        try:
            os.set_blocking(self.fd, False)
            self.resize(cols, rows)
        except OSError:
            self.close()
            raise

    def write(self, data):
        write_all(self.fd, data)

    def resize(self, cols, rows):
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def poll(self):
        pid, status = os.waitpid(self.pid, os.WNOHANG)
        if pid:
            self.pid = None
            return os.waitstatus_to_exitcode(status)
        return None

    def close(self):
        os.close(self.fd)
        if self.pid is None:
            return
        # An unreaped child still owns its PID, including during forkpty startup.
        for send in (os.killpg, os.kill):
            try:
                send(self.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        os.waitpid(self.pid, 0)
        self.pid = None


def run(stdin, emit, shell, spawn=LocalPTY, stopped=lambda: False):
    session = None
    tty = None
    pending = bytearray()
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")

    def output(data, final=False):
        text = decoder.decode(data, final)
        if text:
            emit({"type": "data", "data": text})

    def read_pty():
        try:
            return os.read(tty, CHUNK)
        except BlockingIOError:
            return None
        except OSError as exc:
            if exc.errno != errno.EIO:  # Linux returns EIO after the last slave closes.
                raise
            return b""

    try:
        while not stopped():
            ready = select.select([stdin] + ([] if tty is None else [tty]), [], [], 0.05)[0]
            if stdin in ready:
                chunk = os.read(stdin, CHUNK)
                if not chunk:
                    if pending:
                        raise ValueError("truncated frame")
                    return 0
                pending.extend(chunk)
                while (end := pending.find(b"\n")) >= 0:
                    kind, args = decode(pending[:end])
                    del pending[:end + 1]
                    if kind == "close":
                        return 0
                    if kind == "open" and session is None:
                        session = spawn(shell, *args)
                        tty = session.fd
                        emit({"type": "ready"})
                    elif tty is not None and kind == "write":
                        session.write(*args)
                    elif tty is not None and kind == "resize":
                        session.resize(*args)
                    else:
                        raise ValueError("invalid state")
                if len(pending) > MAX_FRAME:
                    raise ValueError("frame too long")

            if tty is not None and tty in ready:
                data = read_pty()
                if data:
                    output(data)
                elif data == b"":
                    tty = None
            if session is not None and (status := session.poll()) is not None:
                # shortcut: drain at most one frame after exit, even if a background job holds the tty.
                for _ in range(MAX_FRAME // CHUNK):
                    if tty is None or not (data := read_pty()):
                        break
                    output(data)
                output(b"", final=True)
                emit({"type": "exit", "code": status if status >= 0 else None,
                      "signal": -status if status < 0 else None})
                return 0
        return 0
    except (ValueError, RecursionError):
        code = "protocol"
    except BrokenPipeError:
        return 1
    except OSError:
        code = "io"
    finally:
        if session is not None:
            session.close()
    emit({"type": "error", "code": code})
    return 1


def main():
    stopped = False

    def stop(_signal, _frame):
        nonlocal stopped
        stopped = True

    def emit(event):
        write_all(1, (json.dumps(event, separators=(",", ":")) + "\n").encode("ascii"))

    os.set_blocking(1, False)
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, stop)

    try:
        if (not 2 <= len(sys.argv) <= 42 or not os.path.isabs(shell := sys.argv[1])
                or not os.path.isfile(shell) or not os.access(shell, os.X_OK)):
            emit({"type": "error", "code": "shell"})
            return 1
        return run(0, emit, sys.argv[1:], stopped=lambda: stopped)
    except OSError:
        return 1


if __name__ == "__main__":
    sys.exit(main())
