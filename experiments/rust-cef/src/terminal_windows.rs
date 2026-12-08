#![cfg(windows)]

use std::ffi::{OsStr, c_void};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

const SHELL_ENV: &str = "OWNBROWSE_CEF_TERMINAL_SHELL";
const MAX_INPUT: usize = 8192;
const MAX_OUTPUT: usize = 65536;
const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
const PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE: usize = 0x0002_0016;
const STARTF_USESTDHANDLES: u32 = 0x0000_0100;
const INVALID_HANDLE_VALUE: RawHandle = -1isize as RawHandle;

#[repr(C)]
struct Coord {
    x: i16,
    y: i16,
}

#[repr(C)]
struct StartupInfoEx {
    cb: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    position_size_and_fill: [u32; 7],
    flags: u32,
    show_window: u16,
    reserved_size: u16,
    reserved_bytes: *mut u8,
    std_input: RawHandle,
    std_output: RawHandle,
    std_error: RawHandle,
    attributes: *mut c_void,
}

#[repr(C)]
struct ProcessInfo {
    process: RawHandle,
    thread: RawHandle,
    pid: u32,
    tid: u32,
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreatePipe(
        read: *mut RawHandle,
        write: *mut RawHandle,
        security: *const c_void,
        size: u32,
    ) -> i32;
    fn CreatePseudoConsole(
        size: Coord,
        input: RawHandle,
        output: RawHandle,
        flags: u32,
        console: *mut RawHandle,
    ) -> i32;
    fn ClosePseudoConsole(console: RawHandle);
    fn InitializeProcThreadAttributeList(
        list: *mut c_void,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> i32;
    fn UpdateProcThreadAttribute(
        list: *mut c_void,
        flags: u32,
        attribute: usize,
        value: *mut c_void,
        size: usize,
        previous: *mut c_void,
        returned: *mut usize,
    ) -> i32;
    fn DeleteProcThreadAttributeList(list: *mut c_void);
    fn GetBinaryTypeW(path: *const u16, binary_type: *mut u32) -> i32;
    fn CreateProcessW(
        application: *const u16,
        command_line: *mut u16,
        process_security: *const c_void,
        thread_security: *const c_void,
        inherit: i32,
        flags: u32,
        environment: *const c_void,
        cwd: *const u16,
        startup: *mut StartupInfoEx,
        process: *mut ProcessInfo,
    ) -> i32;
    fn WaitForSingleObject(object: RawHandle, milliseconds: u32) -> u32;
    fn TerminateProcess(process: RawHandle, exit_code: u32) -> i32;
}

struct PseudoConsole(RawHandle);

// HPCON is an owned Win32 handle with no creating-thread affinity.
unsafe impl Send for PseudoConsole {}

impl Drop for PseudoConsole {
    fn drop(&mut self) {
        unsafe { ClosePseudoConsole(self.0) };
    }
}

struct Attributes(Vec<usize>);

impl Attributes {
    fn new() -> io::Result<Self> {
        let mut size = 0;
        unsafe { InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size) };
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
        checked(unsafe {
            InitializeProcThreadAttributeList(storage.as_mut_ptr().cast(), 1, 0, &mut size)
        })?;
        Ok(Self(storage))
    }

    fn as_ptr(&mut self) -> *mut c_void {
        self.0.as_mut_ptr().cast()
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.as_ptr()) };
    }
}

fn checked(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn pipe() -> io::Result<(File, File)> {
    let (mut read, mut write) = (null_mut(), null_mut());
    checked(unsafe { CreatePipe(&mut read, &mut write, null(), 0) })?;
    // With no security attributes, neither end is inheritable.
    Ok(unsafe { (File::from_raw_handle(read), File::from_raw_handle(write)) })
}

fn wide(value: &OsStr) -> io::Result<Vec<u16>> {
    let mut units: Vec<_> = value.encode_wide().collect();
    if units.contains(&0) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    units.push(0);
    Ok(units)
}

fn allowed_shell(requested: &Path, configured: Option<&Path>) -> io::Result<PathBuf> {
    let Some(configured) = configured.filter(|path| path.is_absolute() && requested.is_absolute())
    else {
        return Err(io::ErrorKind::PermissionDenied.into());
    };
    let shell = configured.canonicalize()?;
    if requested.canonicalize()? != shell || !shell.is_file() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut binary_type = 0;
    let path = wide(shell.as_os_str())?;
    checked(unsafe { GetBinaryTypeW(path.as_ptr(), &mut binary_type) })?;
    // SCS_32BIT_BINARY / SCS_64BIT_BINARY. Never launch a batch/script wrapper.
    if !matches!(binary_type, 0 | 6)
        || !shell
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(shell)
}

pub struct TerminalSnapshot {
    pub text: String,
    pub running: bool,
}

pub struct Terminal {
    process: Option<Arc<OwnedHandle>>,
    input: Option<SyncSender<String>>,
    writer: Option<JoinHandle<()>>,
    reader: Option<JoinHandle<()>>,
    waiter: Option<JoinHandle<()>>,
    output: Arc<Mutex<TerminalSnapshot>>,
}

impl Terminal {
    /// Launch only the executable selected by the trusted process environment.
    pub fn open(shell: &Path) -> io::Result<Self> {
        let configured = std::env::var_os(SHELL_ENV);
        let shell = allowed_shell(shell, configured.as_deref().map(Path::new))?;
        let root = std::env::var_os("SystemRoot")
            .filter(|root| Path::new(root).is_absolute())
            .ok_or(io::ErrorKind::NotFound)?;
        let env: Vec<_> = ["HOME", "PATH", "SystemRoot", "TEMP", "TMP", "USERPROFILE"]
            .into_iter()
            .filter_map(|key| std::env::var_os(key).map(|value| (key, value)))
            .collect();
        Self::spawn(&shell, "", Path::new(&root), &env)
    }

    fn spawn(
        shell: &Path,
        fixed_args: &str,
        cwd: &Path,
        env: &[(&str, std::ffi::OsString)],
    ) -> io::Result<Self> {
        let application = wide(shell.as_os_str())?;
        let mut command = vec![u16::from(b'"')];
        command.extend_from_slice(&application[..application.len() - 1]);
        command.push(u16::from(b'"'));
        command.extend(fixed_args.encode_utf16());
        command.push(0);
        let cwd = wide(cwd.as_os_str())?;
        // The static keys supplied by callers are ordered case-insensitively.
        let mut environment = Vec::new();
        for (key, value) in env {
            environment.extend(key.encode_utf16());
            environment.push(u16::from(b'='));
            environment.extend(wide(value)?);
        }
        if environment.is_empty() {
            environment.push(0);
        }
        environment.push(0);

        let (pty_in, mut input) = pipe()?;
        let (mut output, pty_out) = pipe()?;
        let state = Arc::new(Mutex::new(TerminalSnapshot {
            text: String::new(),
            running: true,
        }));
        let reader_state = Arc::clone(&state);
        // Keep draining on a separate thread even while ClosePseudoConsole runs.
        let reader = thread::Builder::new().spawn(move || {
            let mut bytes = [0u8; 4099];
            let mut pending = 0;
            while let Ok(count) = output.read(&mut bytes[pending..]) {
                if count == 0 {
                    break;
                }
                let len = pending + count;
                let consumed = append_output(&reader_state, &bytes[..len], false);
                bytes.copy_within(consumed..len, 0);
                pending = len - consumed;
            }
            append_output(&reader_state, &bytes[..pending], true);
            reader_state.lock().unwrap().running = false;
        })?;

        let mut console = null_mut();
        let result = unsafe {
            CreatePseudoConsole(
                Coord { x: 80, y: 24 },
                pty_in.as_raw_handle(),
                pty_out.as_raw_handle(),
                0,
                &mut console,
            )
        };
        drop((pty_in, pty_out));
        if result < 0 {
            let _ = reader.join();
            return Err(io::Error::other(format!(
                "CreatePseudoConsole failed (HRESULT {result:#010x})"
            )));
        }
        let mut terminal = Self {
            process: None,
            input: None,
            writer: None,
            reader: Some(reader),
            waiter: None,
            output: state,
        };
        // Drop ConPTY before joining its I/O workers on a startup error.
        let console = PseudoConsole(console);
        let (sender, queued) = mpsc::sync_channel::<String>(8);
        terminal.writer = Some(thread::Builder::new().spawn(move || {
            for text in queued {
                if input.write_all(text.as_bytes()).is_err() {
                    break;
                }
            }
        })?);
        terminal.input = Some(sender);

        let mut attrs = Attributes::new()?;
        checked(unsafe {
            UpdateProcThreadAttribute(
                attrs.as_ptr(),
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                console.0,
                size_of::<RawHandle>(),
                null_mut(),
                null_mut(),
            )
        })?;
        let mut startup: StartupInfoEx = unsafe { std::mem::zeroed() };
        startup.cb = size_of::<StartupInfoEx>() as u32;
        startup.attributes = attrs.as_ptr();
        // Let ConPTY supply stdio instead of copying the parent's redirected handles.
        startup.flags = STARTF_USESTDHANDLES;
        startup.std_input = INVALID_HANDLE_VALUE;
        startup.std_output = INVALID_HANDLE_VALUE;
        startup.std_error = INVALID_HANDLE_VALUE;
        let mut process: ProcessInfo = unsafe { std::mem::zeroed() };
        checked(unsafe {
            CreateProcessW(
                application.as_ptr(),
                command.as_mut_ptr(),
                null(),
                null(),
                0,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                environment.as_ptr().cast(),
                cwd.as_ptr(),
                &mut startup,
                &mut process,
            )
        })?;
        drop(unsafe { OwnedHandle::from_raw_handle(process.thread) });
        let process = Arc::new(unsafe { OwnedHandle::from_raw_handle(process.process) });
        terminal.process = Some(Arc::clone(&process));
        terminal.waiter = Some(thread::Builder::new().spawn(move || {
            unsafe { WaitForSingleObject(process.as_raw_handle(), u32::MAX) };
            drop(console);
        })?);
        Ok(terminal)
    }

    pub fn write(&self, text: &str) -> io::Result<()> {
        if text.len() > MAX_INPUT {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let input = self.input.as_ref().ok_or(io::ErrorKind::BrokenPipe)?;
        input
            .try_send(text.replace('\n', "\r"))
            .map_err(|error| match error {
                TrySendError::Full(_) => io::ErrorKind::WouldBlock.into(),
                TrySendError::Disconnected(_) => io::ErrorKind::BrokenPipe.into(),
            })
    }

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
        if let Some(process) = self.process.take() {
            // A blocked input write cannot hold up termination of the root shell.
            unsafe { TerminateProcess(process.as_raw_handle(), 1) };
            if let Some(waiter) = self.waiter.take() {
                let _ = waiter.join();
            } else {
                unsafe { WaitForSingleObject(process.as_raw_handle(), u32::MAX) };
            }
        }
        if let Some(writer) = self.writer.take() {
            let _ = writer.join();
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

// Preserve incomplete UTF-8 at read boundaries and replace invalid sequences.
fn append_output(state: &Mutex<TerminalSnapshot>, bytes: &[u8], eof: bool) -> usize {
    let mut output = state.lock().unwrap();
    let mut consumed = 0;
    while consumed < bytes.len() {
        let remaining = &bytes[consumed..];
        match std::str::from_utf8(remaining) {
            Ok(text) => {
                output.text.push_str(text);
                consumed = bytes.len();
            }
            Err(error) => {
                let valid = error.valid_up_to();
                output
                    .text
                    .push_str(std::str::from_utf8(&remaining[..valid]).unwrap());
                consumed += valid;
                if let Some(invalid) = error.error_len() {
                    output.text.push('\u{fffd}');
                    consumed += invalid;
                } else {
                    if eof {
                        output.text.push('\u{fffd}');
                    }
                    break;
                }
            }
        }
    }
    let mut excess = output.text.len().saturating_sub(MAX_OUTPUT);
    while !output.text.is_char_boundary(excess) {
        excess += 1;
    }
    output.text.drain(..excess);
    consumed
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    #[test]
    fn synthetic_conpty() -> io::Result<()> {
        let root = std::env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?;
        let cmd = Path::new(&root).join("System32").join("cmd.exe");
        assert!(allowed_shell(&cmd, None).is_err());
        assert!(allowed_shell(Path::new("cmd.exe"), Some(&cmd)).is_err());
        let cmd = allowed_shell(&cmd, Some(&cmd))?;
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let cwd =
            std::env::temp_dir().join(format!("ownbrowse-conpty-{}-{nonce}", std::process::id()));
        std::fs::create_dir(&cwd)?;
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(cwd.clone());
        assert!(allowed_shell(&cwd, Some(&cwd)).is_err());
        assert!(allowed_shell(&cmd, Some(&cwd)).is_err());
        let invalid = cwd.join("not-a-program.exe");
        std::fs::write(&invalid, b"synthetic fixture")?;
        assert!(allowed_shell(&invalid, Some(&invalid)).is_err());

        let env = [("SystemRoot", root)];
        assert!(Terminal::spawn(&invalid, "", &cwd, &env).is_err());
        let mut terminal = Terminal::spawn(&cmd, " /d /q", &cwd, &env)?;
        assert!(terminal.running());
        assert!(terminal.write(&"x".repeat(MAX_INPUT + 1)).is_err());
        terminal.write("set OB_PROOF=proof\necho PTY_%OB_PROOF%\nexit\n")?;
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut text = String::new();
        loop {
            let packet = terminal.poll();
            text.push_str(&packet.text);
            if !packet.running {
                break;
            }
            assert!(Instant::now() < deadline, "shell did not exit: {text:?}");
            thread::sleep(Duration::from_millis(10));
        }
        assert!(text.contains("PTY_proof"), "{text:?}");
        assert!(terminal.poll().text.is_empty());
        terminal.close();
        assert!(terminal.write("closed").is_err());

        let mut terminal = Terminal::spawn(&cmd, " /d /q", &cwd, &env)?;
        terminal.close();
        terminal.close();
        assert!(!terminal.running());
        Ok(())
    }

    #[test]
    fn output_is_bounded_and_preserves_split_utf8() {
        let state = Mutex::new(TerminalSnapshot {
            text: String::new(),
            running: true,
        });
        assert_eq!(append_output(&state, b"a\xf0\x9f", false), 1);
        append_output(&state, b"\xf0\x9f\x90\x88\xff", false);
        assert_eq!(state.lock().unwrap().text, "a🐈�");
        append_output(&state, "é".repeat(MAX_OUTPUT / 2 + 1).as_bytes(), false);
        assert_eq!(state.lock().unwrap().text, "é".repeat(MAX_OUTPUT / 2));
    }
}
