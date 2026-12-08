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
#[path = "terminal_profiles.rs"]
pub(crate) mod profiles;
const MAX_INPUT: usize = 8192;
const MAX_FRAME: u64 = 65536;
const MAX_OUTPUT: usize = 65536;

pub struct TerminalSnapshot {
    pub text: String,
    pub running: bool,
    pub code: Option<i64>,
}

pub struct Terminal {
    child: Option<Child>,
    input: Option<SyncSender<String>>,
    writer: Option<JoinHandle<()>>,
    reader: Option<JoinHandle<()>>,
    output: Arc<Mutex<TerminalSnapshot>>,
}

fn executable(path: &Path) -> io::Result<PathBuf> {
    if !path.is_absolute() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let shell = path.canonicalize()?;
    let metadata = shell.metadata()?;
    if !metadata.is_file() || metadata.permissions().mode() & 0o111 == 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(shell)
}

impl Terminal {
    pub fn open(profile: &profiles::Profile) -> io::Result<Self> {
        Self::spawn(
            &profile.command,
            &profile.args,
            &profile.cwd,
            std::env::var_os("HOME").as_deref(),
            std::env::var_os("PATH").as_deref(),
        )
    }

    fn spawn(
        shell: &Path,
        args: &[String],
        cwd: &Path,
        home: Option<&OsStr>,
        path: Option<&OsStr>,
    ) -> io::Result<Self> {
        // Resolve the trusted helper before changing into the reviewed shell directory.
        let python = std::env::split_paths(path.unwrap_or(OsStr::new("/usr/bin:/bin")))
            .filter(|dir| dir.is_absolute())
            .find_map(|dir| executable(&dir.join("python3")).ok())
            .ok_or(io::ErrorKind::NotFound)?;
        let mut command = Command::new(python);
        command
            .args(["-I", "-S", "-u", "-c", BRIDGE])
            .arg(shell)
            .args(args)
            .env_clear()
            .current_dir(cwd)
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
            code: None,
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
                if event["type"] == "exit" {
                    output.lock().unwrap().code = event["code"]
                        .as_i64()
                        .or_else(|| event["signal"].as_i64().map(|s| 128 + s));
                }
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
        self.send(json!({"type":"write","data":text}))
    }

    pub fn resize(&self, cols: u16, rows: u16) -> io::Result<()> {
        if !(2..=500).contains(&cols) || !(1..=300).contains(&rows) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        self.send(json!({"type":"resize","cols":cols,"rows":rows}))
    }

    fn send(&self, frame: Value) -> io::Result<()> {
        let input = self.input.as_ref().ok_or(io::ErrorKind::BrokenPipe)?;
        input.try_send(frame.to_string()).map_err(|err| match err {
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
            code: output.code,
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
        assert!(executable(Path::new("sh")).is_err());
        let shell = executable(shell).unwrap();
        let mut terminal = Terminal::spawn(
            &shell,
            &[],
            home.path(),
            Some(home.path().as_os_str()),
            Some(std::ffi::OsStr::new(
                "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
            )),
        )
        .unwrap();
        assert!(terminal.write(&"x".repeat(8193)).is_err());
        terminal.resize(97, 33).unwrap();
        assert!(terminal.resize(0, 0).is_err());
        terminal
            .write("stty size; printf 'PTY_%s:%s\\n' proof \"$HOME\"; exit 7\r")
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut output = String::new();
        loop {
            let state = terminal.poll();
            output.push_str(&state.text);
            if !state.running {
                assert_eq!(state.code, Some(7));
                break;
            }
            assert!(Instant::now() < deadline, "PTY did not exit");
            thread::sleep(Duration::from_millis(10));
        }
        assert!(output.contains("33 97\r\n"), "{output:?}");
        assert!(
            output.contains(&format!("PTY_proof:{}\r\n", home.path().display())),
            "{output:?}"
        );
        terminal.close();
        assert!(terminal.write("no").is_err());

        let mut terminal = Terminal::spawn(
            &shell,
            &[],
            home.path(),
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
