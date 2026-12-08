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

#[path = "terminal_profiles.rs"]
pub(crate) mod profiles;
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
    fn ResizePseudoConsole(console: RawHandle, size: Coord) -> i32;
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
    fn GetExitCodeProcess(process: RawHandle, code: *mut u32) -> i32;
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

fn executable(path: &Path) -> io::Result<PathBuf> {
    if !path.is_absolute() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let shell = path.canonicalize()?;
    if !shell.is_file() {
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

// CreateProcessW takes one command line. Quote each argv element using the CRT convention.
fn command_line(application: &[u16], args: &[String]) -> io::Result<Vec<u16>> {
    let quote = b'"' as u16;
    let slash = b'\\' as u16;
    let mut line = vec![quote];
    line.extend_from_slice(&application[..application.len() - 1]);
    line.push(quote);
    for arg in args {
        if arg.contains('\0') {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        line.push(b' ' as u16);
        if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
            line.extend(arg.encode_utf16());
            continue;
        }
        line.push(quote);
        let mut escapes = 0;
        for unit in arg.encode_utf16() {
            if unit == slash {
                escapes += 1;
                continue;
            }
            let count = if unit == quote {
                2 * escapes + 1
            } else {
                escapes
            };
            line.extend(std::iter::repeat_n(slash, count));
            line.push(unit);
            escapes = 0;
        }
        line.extend(std::iter::repeat_n(slash, 2 * escapes));
        line.push(quote);
    }
    line.push(0);
    Ok(line)
}

pub struct TerminalSnapshot {
    pub text: String,
    pub running: bool,
    pub code: Option<i64>,
}

pub struct Terminal {
    process: Option<Arc<OwnedHandle>>,
    console: Arc<Mutex<Option<PseudoConsole>>>,
    input: Option<SyncSender<String>>,
    writer: Option<JoinHandle<()>>,
    reader: Option<JoinHandle<()>>,
    waiter: Option<JoinHandle<()>>,
    output: Arc<Mutex<TerminalSnapshot>>,
}

impl Terminal {
    pub fn open(profile: &profiles::Profile) -> io::Result<Self> {
        let env: Vec<_> = ["HOME", "PATH", "SystemRoot", "TEMP", "TMP", "USERPROFILE"]
            .into_iter()
            .filter_map(|key| std::env::var_os(key).map(|value| (key, value)))
            .collect();
        Self::spawn(&profile.command, &profile.args, &profile.cwd, &env)
    }

    fn spawn(
        shell: &Path,
        args: &[String],
        cwd: &Path,
        env: &[(&str, std::ffi::OsString)],
    ) -> io::Result<Self> {
        let application = wide(shell.as_os_str())?;
        let mut command = command_line(&application, args)?;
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
            code: None,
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
            console: Arc::default(),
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
        let slot = Arc::clone(&terminal.console);
        *slot.lock().unwrap() = Some(console);
        let exit = Arc::clone(&terminal.output);
        terminal.waiter = Some(thread::Builder::new().spawn(move || {
            unsafe { WaitForSingleObject(process.as_raw_handle(), u32::MAX) };
            let mut code = 0;
            if unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut code) } != 0 {
                exit.lock().unwrap().code = Some(code.into());
            }
            slot.lock().unwrap().take();
        })?);
        Ok(terminal)
    }

    pub fn write(&self, text: &str) -> io::Result<()> {
        if text.len() > MAX_INPUT {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let input = self.input.as_ref().ok_or(io::ErrorKind::BrokenPipe)?;
        input
            .try_send(text.to_owned())
            .map_err(|error| match error {
                TrySendError::Full(_) => io::ErrorKind::WouldBlock.into(),
                TrySendError::Disconnected(_) => io::ErrorKind::BrokenPipe.into(),
            })
    }

    pub fn resize(&self, cols: u16, rows: u16) -> io::Result<()> {
        if !(2..=500).contains(&cols) || !(1..=300).contains(&rows) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let slot = self.console.lock().unwrap();
        let console = slot.as_ref().ok_or(io::ErrorKind::BrokenPipe)?;
        let hr = unsafe {
            ResizePseudoConsole(
                console.0,
                Coord {
                    x: cols as i16,
                    y: rows as i16,
                },
            )
        };
        if hr < 0 {
            return Err(io::Error::other(format!("ResizePseudoConsole: {hr:#x}")));
        }
        Ok(())
    }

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
        if let Some(process) = self.process.take() {
            // A blocked input write cannot hold up termination of the root shell.
            unsafe { TerminateProcess(process.as_raw_handle(), 1) };
            if let Some(waiter) = self.waiter.take() {
                let _ = waiter.join();
            } else {
                unsafe { WaitForSingleObject(process.as_raw_handle(), u32::MAX) };
            }
        }
        self.console.lock().unwrap().take();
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
    fn windows_decodes_the_approved_argv_exactly() {
        #[link(name = "shell32")]
        unsafe extern "system" {
            fn CommandLineToArgvW(line: *const u16, argc: *mut i32) -> *mut *mut u16;
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn LocalFree(memory: *mut c_void) -> *mut c_void;
        }
        let program = r"C:\Synthetic Path\test.exe";
        let args = [
            "",
            "two words",
            r#"foo"bar"#,
            r#"a\"b"#,
            "a b\\",
            ";literal",
        ];
        let line = command_line(&wide(program.as_ref()).unwrap(), &args.map(String::from)).unwrap();
        let mut count = 0;
        let argv = unsafe { CommandLineToArgvW(line.as_ptr(), &mut count) };
        assert!(!argv.is_null());
        let strings: Vec<_> = unsafe { std::slice::from_raw_parts(argv, count as usize) }
            .iter()
            .map(|&p| {
                let mut len = 0;
                while unsafe { *p.add(len) } != 0 {
                    len += 1;
                }
                String::from_utf16(unsafe { std::slice::from_raw_parts(p, len) }).unwrap()
            })
            .collect();
        unsafe {
            LocalFree(argv.cast());
        }
        assert_eq!(
            strings,
            [program].into_iter().chain(args).collect::<Vec<_>>()
        );
    }

    #[test]
    fn synthetic_conpty() -> io::Result<()> {
        let root = std::env::var_os("SystemRoot").ok_or(io::ErrorKind::NotFound)?;
        let cmd = Path::new(&root).join("System32").join("cmd.exe");
        assert!(executable(Path::new("cmd.exe")).is_err());
        let cmd = executable(&cmd)?;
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
        assert!(executable(&cwd).is_err());
        let invalid = cwd.join("not-a-program.exe");
        std::fs::write(&invalid, b"synthetic fixture")?;
        assert!(executable(&invalid).is_err());

        let env = [("SystemRoot", root)];
        assert!(Terminal::spawn(&invalid, &[], &cwd, &env).is_err());
        let mut terminal = Terminal::spawn(&cmd, &["/d".into(), "/q".into()], &cwd, &env)?;
        assert!(terminal.running());
        assert!(terminal.write(&"x".repeat(MAX_INPUT + 1)).is_err());
        terminal.resize(110, 39)?;
        assert!(terminal.resize(0, 0).is_err());
        terminal.write("set OB_PROOF=proof\recho PTY_%OB_PROOF%\rexit\r")?;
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

        let mut terminal = Terminal::spawn(&cmd, &["/d".into(), "/q".into()], &cwd, &env)?;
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
            code: None,
        });
        assert_eq!(append_output(&state, b"a\xf0\x9f", false), 1);
        append_output(&state, b"\xf0\x9f\x90\x88\xff", false);
        assert_eq!(state.lock().unwrap().text, "a🐈�");
        append_output(&state, "é".repeat(MAX_OUTPUT / 2 + 1).as_bytes(), false);
        assert_eq!(state.lock().unwrap().text, "é".repeat(MAX_OUTPUT / 2));
    }
}
