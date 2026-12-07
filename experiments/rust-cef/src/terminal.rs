#![cfg(unix)]

use serde_json::{Value, json};
use std::ffi::OsStr;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{
    Arc, Mutex,
    mpsc::{self, SyncSender, TrySendError},
};
use std::thread::{self, JoinHandle};

const BRIDGE: &str = include_str!("../terminal/bridge.py");
const SHELL_ENV: &str = "OWNBROWSE_CEF_TERMINAL_SHELL";
const MAX_INPUT: usize = 8192;
const MAX_FRAME: u64 = 65536;
const MAX_OUTPUT: usize = 65536;

pub struct TerminalSnapshot {
    pub text: String,
    pub running: bool,
}

pub struct Terminal {
    child: Option<Child>,
    input: Option<SyncSender<String>>,
    writer: Option<JoinHandle<()>>,
    reader: Option<JoinHandle<()>>,
    output: Arc<Mutex<TerminalSnapshot>>,
}

fn allowed_shell(requested: &Path, configured: Option<&Path>) -> io::Result<PathBuf> {
    let Some(configured) = configured.filter(|path| path.is_absolute() && requested.is_absolute())
    else {
        return Err(io::ErrorKind::PermissionDenied.into());
    };
    let shell = configured.canonicalize()?;
    if requested.canonicalize()? != shell {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let metadata = shell.metadata()?;
    if !metadata.is_file() || metadata.permissions().mode() & 0o111 == 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(shell)
}

impl Terminal {
    /// Launch only the shell selected by the trusted process environment.
    pub fn open(shell: &Path) -> io::Result<Self> {
        let configured = std::env::var_os(SHELL_ENV);
        let shell = allowed_shell(shell, configured.as_deref().map(Path::new))?;
        Self::spawn(
            &shell,
            std::env::var_os("HOME").as_deref(),
            std::env::var_os("PATH").as_deref(),
        )
    }

    fn spawn(shell: &Path, home: Option<&OsStr>, path: Option<&OsStr>) -> io::Result<Self> {
        let mut command = Command::new("python3");
        command
            .args(["-I", "-S", "-u", "-c", BRIDGE])
            .arg(shell)
            .env_clear()
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(home) = home {
            command.env("HOME", home);
        }
        if let Some(path) = path {
            command.env("PATH", path);
        }

        let mut child = command.spawn()?;
        let mut stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let output = Arc::new(Mutex::new(TerminalSnapshot {
            text: String::new(),
            running: true,
        }));
        let mut terminal = Self {
            child: Some(child),
            input: None,
            writer: None,
            reader: None,
            output: Arc::clone(&output),
        };
        let reader = thread::Builder::new().spawn(move || {
            let mut stdout = BufReader::new(stdout);
            let mut frame = Vec::new();
            loop {
                frame.clear();
                match stdout
                    .by_ref()
                    .take(MAX_FRAME + 1)
                    .read_until(b'\n', &mut frame)
                {
                    Ok(n) if n > 0 && frame.last() == Some(&b'\n') => {}
                    _ => break,
                }
                let Ok(event) = serde_json::from_slice::<Value>(&frame) else {
                    break;
                };
                if let (Some("data"), Some(text)) = (event["type"].as_str(), event["data"].as_str())
                {
                    let mut state = output.lock().unwrap();
                    state.text.push_str(text);
                    let mut excess = state.text.len().saturating_sub(MAX_OUTPUT);
                    while !state.text.is_char_boundary(excess) {
                        excess += 1;
                    }
                    state.text.drain(..excess);
                }
            }
            output.lock().unwrap().running = false;
        });
        match reader {
            Ok(reader) => terminal.reader = Some(reader),
            Err(error) => {
                drop(stdin);
                return Err(error);
            }
        }

        let (input, queued) = mpsc::sync_channel::<String>(8);
        let writer = thread::Builder::new().spawn(move || {
            if stdin
                .write_all(b"{\"type\":\"open\",\"cols\":80,\"rows\":24}\n")
                .is_err()
            {
                return;
            }
            for frame in queued {
                if writeln!(stdin, "{frame}").is_err() {
                    return;
                }
            }
            // EOF asks the bridge to close and reap its PTY.
        })?;
        terminal.writer = Some(writer);
        terminal.input = Some(input);
        Ok(terminal)
    }

    pub fn write(&self, text: &str) -> io::Result<()> {
        if text.len() > MAX_INPUT {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let input = self.input.as_ref().ok_or(io::ErrorKind::BrokenPipe)?;
        input
            .try_send(json!({"type": "write", "data": text}).to_string())
            .map_err(|err| match err {
                TrySendError::Full(_) => io::ErrorKind::WouldBlock.into(),
                TrySendError::Disconnected(_) => io::ErrorKind::BrokenPipe.into(),
            })
    }

    /// Drain the latest bounded chunk of output since the last poll.
    pub fn poll(&self) -> TerminalSnapshot {
        let mut output = self.output.lock().unwrap();
        TerminalSnapshot {
            text: std::mem::take(&mut output.text),
            running: output.running,
        }
    }

    pub fn running(&self) -> bool {
        self.output.lock().unwrap().running
    }

    pub fn close(&mut self) {
        self.input.take();
        if let Some(writer) = self.writer.take() {
            let _ = writer.join();
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn synthetic_pty() {
        let home = tempfile::tempdir().unwrap();
        let shell = Path::new("/bin/sh");
        assert!(allowed_shell(shell, None).is_err());
        assert!(allowed_shell(shell, Some(Path::new("/bin/false"))).is_err());
        assert!(allowed_shell(Path::new("sh"), Some(shell)).is_err());
        let shell = allowed_shell(shell, Some(shell)).unwrap();
        let mut terminal = Terminal::spawn(
            &shell,
            Some(home.path().as_os_str()),
            Some(std::ffi::OsStr::new(
                "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            )),
        )
        .unwrap();
        assert!(terminal.write(&"x".repeat(8193)).is_err());
        terminal
            .write("printf 'PTY_%s:%s\\n' proof \"$HOME\"; exit\n")
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut output = String::new();
        loop {
            let state = terminal.poll();
            output.push_str(&state.text);
            if !state.running {
                break;
            }
            assert!(Instant::now() < deadline, "PTY did not exit");
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            output.contains(&format!("PTY_proof:{}\r\n", home.path().display())),
            "{output:?}"
        );
        terminal.close();
        assert!(terminal.write("no").is_err());

        let mut terminal = Terminal::spawn(
            &shell,
            Some(home.path().as_os_str()),
            Some(std::ffi::OsStr::new(
                "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            )),
        )
        .unwrap();
        let pid = terminal.child.as_ref().unwrap().id();
        terminal.close();
        assert!(!terminal.poll().running);
        assert!(terminal.child.is_none(), "bridge {pid} was not reaped");
    }
}
