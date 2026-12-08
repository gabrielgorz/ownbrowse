# Local terminal bridge (CEF experiment)

Launch a fresh process per session with a trusted POSIX Python 3.9+ executable:

```text
python3 -I -S -u experiments/rust-cef/terminal/bridge.py /absolute/path/to/program [arg ...]
```

The host passes the approved executable and argv as separate process arguments
and starts the bridge in the approved directory. The bridge checks that the
path is absolute, regular and executable, then calls execve with those arguments.
The host must not take the path or send terminal input from sites, plugins,
agent-writable configuration, or page-controlled events. Pipe stdin/stdout
privately and use a trusted working directory and environment. The shell has
normal local-user privileges. The bridge does not listen on any socket.

## Profiles and sessions

The host reads `agent/cef-config/terminais.json` under its data directory.
When that file is absent, it reads the v0.2.22 name `terminals.json`.
Both accept the v0.2.22 profile format.

```json
{"terminals":[{"name":"Project shell","command":"/bin/sh","args":["-i"],"cwd":"~/work"}]}
```

The list also shows the system shell and installed CLI programs from the product
catalog. Opening a profile seals its resolved executable, arguments and working
directory. With **Require my approval** enabled, the person reviews and approves
the profile before opening it. A space can reopen its running sessions and
replay up to 64 KiB of recent output. The host allows eight sessions across
normal spaces. Closing the app ends these sessions.

## Protocol

UTF-8 NDJSON, exactly one object per line, with a terminating LF. Unknown
messages, duplicate or extra fields, invalid types and out-of-order requests
are fatal. The byte limit per input frame is 65,536 excluding LF.

| Host input | Meaning |
| --- | --- |
| `{"type":"open","cols":80,"rows":24}` | Start the only PTY. Send once before write or resize. |
| `{"type":"write","data":"text"}` | User terminal input, up to 8,192 UTF-8 bytes. |
| `{"type":"resize","cols":100,"rows":30}` | Set integer columns 2–500 and rows 1–300, same bounds as open. |
| `{"type":"close"}` | Close and reap the shell, including if sent before open. |

| Bridge output | Meaning |
| --- | --- |
| `{"type":"ready"}` | PTY allocated. Shell startup failure can still produce exit code 127. |
| `{"type":"data","data":"text"}` | Terminal output in bounded chunks, with invalid UTF-8 replaced. Render as terminal data only. |
| `{"type":"exit","code":7,"signal":null}` | Shell exited on its own. On signal death, code is null and signal is a number. |
| `{"type":"error","code":"protocol"}` | Fatal error. Codes are `shell`, `protocol` and `io`. |

Keep stdin open to receive shell output and drain stdout continuously. Incomplete
input at EOF is an error. A write that cannot finish in one second ends the
session. Close or clean EOF shuts down the session without an exit event. The
host should wait for bridge process exit to confirm cleanup and must not
hard-kill it in the ordinary shutdown path. Closing the PTY also hangs up the
controlling terminal. Detached jobs are not tracked or contained. This is not
a sandbox for the shell.

Run the fake PTY checks and the native smoke with a temporary home and
synthetic `/bin/sh` input:

```sh
python3 -B -m unittest discover -s experiments/rust-cef/terminal -v
```
