//! Native consent and secret display. No password is put in process arguments or shell IPC.
use cef::*;
use std::{path::PathBuf, sync::mpsc::Sender};

pub(crate) fn pick(host: &BrowserHost, export: bool, tx: Sender<Option<PathBuf>>) {
    let (mode, name) = if export {
        (FileDialogMode::SAVE, Some(CefString::from("passwords.csv")))
    } else {
        (FileDialogMode::OPEN, None)
    };
    let mut filters = CefStringList::new();
    filters.append(".csv");
    host.run_file_dialog(
        mode,
        None,
        name.as_ref(),
        Some(&mut filters),
        Some(&mut CsvPicker::new(tx)),
    );
}

wrap_run_file_dialog_callback! {
    struct CsvPicker { tx: Sender<Option<PathBuf>> }
    impl RunFileDialogCallback {
        fn on_file_dialog_dismissed(&self, paths: Option<&mut CefStringList>) {
            let path = paths.and_then(|paths| {
                let mut iter = CefStringList::from(<*mut cef::sys::_cef_string_list_t>::from(paths)).into_iter();
                let path = PathBuf::from(iter.next()?);
                (path.is_absolute() && iter.next().is_none()).then_some(path)
            });
            let _ = self.tx.send(path);
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use objc2::{
        msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject, Bool},
    };
    use std::{ffi::CString, time::Duration};

    fn string(text: &str) -> Option<Retained<AnyObject>> {
        let class = AnyClass::get(c"NSString")?;
        let text = CString::new(text).ok()?;
        unsafe { msg_send![class, stringWithUTF8String: text.as_ptr()] }
    }

    pub fn window_active(window: &cef::Window, content: &cef::Browser) -> bool {
        use cef::{ImplBrowser, ImplBrowserHost, ImplWindow};
        let Some(class) = AnyClass::get(c"NSApplication") else {
            return false;
        };
        unsafe {
            let app: *mut AnyObject = msg_send![class, sharedApplication];
            let active: Bool = msg_send![app, isActive];
            let key: *mut AnyObject = msg_send![app, keyWindow];
            if !active.as_bool() || key.is_null() {
                return false;
            }
            // CEF hosts the selected page in a focusable overlay with its own Cocoa window.
            [
                Some(window.window_handle()),
                content.host().map(|h| h.window_handle()),
            ]
            .into_iter()
            .flatten()
            .any(|handle| {
                let Some(view) = handle.cast::<AnyObject>().as_ref() else {
                    return false;
                };
                let owner: *mut AnyObject = msg_send![view, window];
                owner == key
            })
        }
    }

    pub fn alert(message: &str, button: Option<&str>, cancel: &str) -> bool {
        let Some(class) = AnyClass::get(c"NSAlert") else {
            return false;
        };
        let (Some(message), Some(cancel)) = (string(message), string(cancel)) else {
            return false;
        };
        unsafe {
            let alert: Retained<AnyObject> = msg_send![class, new];
            let _: () = msg_send![&alert, setMessageText: &*message];
            let _: Retained<AnyObject> = msg_send![&alert, addButtonWithTitle: &*cancel];
            if let Some(button) = button.and_then(string) {
                let _: Retained<AnyObject> = msg_send![&alert, addButtonWithTitle: &*button];
            }
            let result: isize = msg_send![&alert, runModal];
            result == 1001
        }
    }

    #[link(name = "LocalAuthentication", kind = "framework")]
    unsafe extern "C" {}

    pub fn authenticate(reason: &str) -> bool {
        let Some(class) = AnyClass::get(c"LAContext") else {
            return false;
        };
        let Some(reason) = string(reason) else {
            return false;
        };
        unsafe {
            let context: Retained<AnyObject> = msg_send![class, new];
            let mut error: *mut AnyObject = std::ptr::null_mut();
            let available: Bool = msg_send![&context, canEvaluatePolicy: 1isize, error: &mut error];
            if !available.as_bool() {
                let Some(error) = error.as_ref() else {
                    return false;
                };
                let code: isize = msg_send![error, code];
                return matches!(code, -6 | -7); // No biometrics or no enrollment. Lockouts fail closed.
            }
            let (tx, rx) = std::sync::mpsc::channel();
            let reply = block2::RcBlock::new(move |success: Bool, _: *mut AnyObject| {
                let _ = tx.send(success.as_bool());
            });
            let _: () = msg_send![&context, evaluatePolicy: 1isize, localizedReason: &*reason, reply: &*reply];
            let approved = rx.recv_timeout(Duration::from_secs(45)).unwrap_or(false);
            let _: () = msg_send![&context, invalidate];
            approved
        }
    }

    fn write_to(board: &AnyObject, secret: &str) -> Option<isize> {
        let (value, kind) = (string(secret)?, string("public.utf8-plain-text")?);
        unsafe {
            let _: isize = msg_send![board, prepareForNewContentsWithOptions: 1usize];
            let wrote: Bool = msg_send![board, setString: &*value, forType: &*kind];
            wrote.as_bool().then(|| msg_send![board, changeCount])
        }
    }

    fn clear_if_current(board: &AnyObject, change: isize) {
        unsafe {
            let now: isize = msg_send![board, changeCount];
            if change == now {
                let _: isize = msg_send![board, clearContents];
            }
        }
    }

    pub fn copy(secret: &str) -> bool {
        let Some(class) = AnyClass::get(c"NSPasteboard") else {
            return false;
        };
        let board: Retained<AnyObject> = unsafe { msg_send![class, generalPasteboard] };
        if let Some(change) = write_to(&board, secret) {
            set_expiry(change);
            true
        } else {
            false
        }
    }

    thread_local! { static OWNER: std::cell::Cell<Option<isize>> = const { std::cell::Cell::new(None) }; }
    fn set_expiry(change: isize) {
        OWNER.set(Some(change));
        if cef::post_delayed_task(cef::ThreadId::UI, Some(&mut Clear::new(change)), 30_000) == 0 {
            clear();
        }
    }
    use cef::*;
    wrap_task! {
        struct Clear { change: isize }
        impl Task {
            fn execute(&self) { if OWNER.get() == Some(self.change) { clear(); } }
        }
    }
    pub fn clear() {
        if let Some(change) = OWNER.take()
            && let Some(class) = AnyClass::get(c"NSPasteboard")
        {
            unsafe {
                let board: Retained<AnyObject> = msg_send![class, generalPasteboard];
                clear_if_current(&board, change);
            }
        }
    }
    #[test]
    #[ignore = "requires a macOS pasteboard service"]
    fn expiry_only_clears_our_write_on_an_isolated_pasteboard() {
        let class = AnyClass::get(c"NSPasteboard").unwrap();
        unsafe {
            let board: Retained<AnyObject> = msg_send![class, pasteboardWithUniqueName];
            let first = write_to(&board, "synthetic first").unwrap();
            let second = write_to(&board, "synthetic replacement").unwrap();
            assert_ne!(first, second);
            clear_if_current(&board, first);
            let kind = string("public.utf8-plain-text").unwrap();
            let value: Option<Retained<AnyObject>> = msg_send![&board, stringForType: &*kind];
            let expected = string("synthetic replacement").unwrap();
            let matches: Bool = msg_send![&*value.unwrap(), isEqualToString: &*expected];
            assert!(matches.as_bool());
            clear_if_current(&board, second);
            let value: Option<Retained<AnyObject>> = msg_send![&board, stringForType: &*kind];
            assert!(value.is_none());
            let _: () = msg_send![&board, releaseGlobally];
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::{
        io::Write,
        process::{Child, Command, Stdio},
        time::Duration,
    };
    pub fn alert(message: &str, button: Option<&str>, cancel: &str) -> bool {
        let mut command = Command::new("/usr/bin/zenity");
        command.stdout(Stdio::null()).stderr(Stdio::null());
        if let Some(button) = button {
            command
                .args([
                    "--question",
                    "--default-cancel",
                    "--no-markup",
                    "--title=Ownbrowse",
                    "--ok-label",
                    button,
                    "--cancel-label",
                    cancel,
                    "--text",
                    message,
                ])
                .status()
                .is_ok_and(|s| s.success())
        } else {
            if let Ok(mut child) = command
                .args(["--text-info", "--title=Ownbrowse"])
                .stdin(Stdio::piped())
                .spawn()
            {
                if let Some(mut input) = child.stdin.take() {
                    let _ = input.write_all(message.as_bytes());
                }
                let _ = child.wait();
            }
            false
        }
    }
    pub fn authenticate(_: &str) -> bool {
        true
    }
    thread_local! { static OWNER: std::cell::RefCell<Option<Child>> = const { std::cell::RefCell::new(None) }; }
    pub fn clear() {
        if let Some(mut child) = OWNER.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    pub fn copy(secret: &str) -> bool {
        let (cmd, args): (_, &[&str]) = if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            (
                "/usr/bin/wl-copy",
                &["--foreground", "--type", "text/plain"],
            )
        } else {
            (
                "/usr/bin/xclip",
                &["-quiet", "-selection", "clipboard", "-i"],
            )
        };
        clear();
        let Ok(mut child) = Command::new(cmd)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        else {
            return false;
        };
        if !child
            .stdin
            .take()
            .is_some_and(|mut input| input.write_all(secret.as_bytes()).is_ok())
        {
            let _ = child.kill();
            let _ = child.wait();
            return false;
        }
        let id = child.id();
        OWNER.replace(Some(child));
        if cef::post_delayed_task(
            cef::ThreadId::UI,
            Some(&mut Clear::new(id)),
            Duration::from_secs(30).as_millis() as i64,
        ) == 0
        {
            clear();
        }
        true
    }
    use cef::*;
    wrap_task! {
        struct Clear { id: u32 }
        impl Task {
            fn execute(&self) { if OWNER.with_borrow(|child| child.as_ref().is_some_and(|c| c.id() == self.id)) { clear(); } }
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use cef::*;
    use std::ffi::c_void;
    type Handle = *mut c_void;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(owner: Handle, text: *const u16, title: *const u16, style: u32) -> i32;
        fn GetActiveWindow() -> Handle;
        fn OpenClipboard(owner: Handle) -> i32;
        fn CloseClipboard() -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, data: Handle) -> Handle;
        fn GetClipboardSequenceNumber() -> u32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> Handle;
        fn GlobalLock(mem: Handle) -> Handle;
        fn GlobalUnlock(mem: Handle) -> i32;
        fn GlobalFree(mem: Handle) -> Handle;
    }
    pub fn alert(message: &str, button: Option<&str>, _: &str) -> bool {
        let message: Vec<_> = message.encode_utf16().chain([0]).collect();
        let title: Vec<_> = "Ownbrowse".encode_utf16().chain([0]).collect();
        unsafe {
            let owner = GetActiveWindow();
            !owner.is_null()
                && MessageBoxW(
                    owner,
                    message.as_ptr(),
                    title.as_ptr(),
                    if button.is_some() { 0x131 } else { 0 },
                ) == 1
        }
    }
    pub fn authenticate(_: &str) -> bool {
        true
    }
    thread_local! { static OWNER: std::cell::Cell<Option<u32>> = const { std::cell::Cell::new(None) }; }
    pub fn copy(secret: &str) -> bool {
        let data = zeroize::Zeroizing::new(secret.encode_utf16().chain([0]).collect::<Vec<_>>());
        unsafe {
            let window = GetActiveWindow();
            if window.is_null() || OpenClipboard(window) == 0 {
                return false;
            }
            let mem = GlobalAlloc(2, data.len() * 2);
            let out = if mem.is_null() {
                std::ptr::null_mut()
            } else {
                GlobalLock(mem)
            };
            let ok = if out.is_null() {
                false
            } else {
                std::ptr::copy_nonoverlapping(data.as_ptr(), out.cast::<u16>(), data.len());
                GlobalUnlock(mem);
                EmptyClipboard() != 0 && !SetClipboardData(13, mem).is_null()
            };
            if !ok && !mem.is_null() {
                GlobalFree(mem);
            }
            let seq = GetClipboardSequenceNumber();
            CloseClipboard();
            if ok {
                OWNER.set(Some(seq));
                if post_delayed_task(ThreadId::UI, Some(&mut Clear::new(seq)), 30_000) == 0 {
                    clear();
                }
            }
            ok
        }
    }
    pub fn clear() {
        unsafe {
            if let Some(seq) = OWNER.take()
                && OpenClipboard(std::ptr::null_mut()) != 0
            {
                if GetClipboardSequenceNumber() == seq {
                    EmptyClipboard();
                }
                CloseClipboard();
            }
        }
    }
    wrap_task! {
        struct Clear { seq: u32 }
        impl Task { fn execute(&self) { if OWNER.get() == Some(self.seq) { clear(); } } }
    }
}
#[cfg(target_os = "macos")]
pub(crate) use platform::window_active;
pub(crate) use platform::{alert, authenticate, clear, copy};
