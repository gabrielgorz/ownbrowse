//! Document-scoped vault transport. Only trusted native UI may call approve.
use crate::{
    vault::{Login, origin_of},
    vault_worker::{Operation, Outcome, VaultWorker},
};
use cef::*;
use ring::rand::{SecureRandom, SystemRandom};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    io,
    path::PathBuf,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

pub(crate) const CONTENT: &str = "ownbrowse:vault:normal-content";
pub(crate) fn native_confirmation_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::path::Path::new("/usr/bin/zenity").is_file()
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn confirm(origin: &str, save: bool) -> bool {
    use objc2::{
        MainThreadMarker, msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject},
    };
    use std::ffi::CString;

    let Some(_main_thread) = MainThreadMarker::new() else {
        return false;
    };
    let Some(alert_class) = AnyClass::get(c"NSAlert") else {
        return false;
    };
    let Some(string_class) = AnyClass::get(c"NSString") else {
        return false;
    };
    let action = if save { "Save login" } else { "Fill login" };
    let Ok(message) = CString::new(format!("{action} for {origin}?")) else {
        return false;
    };
    let button = if save { c"Save" } else { c"Fill" };
    // Cancel is the default, including when the user presses Return.
    unsafe {
        let alert: Retained<AnyObject> = msg_send![alert_class, new];
        let message: Retained<AnyObject> =
            msg_send![string_class, stringWithUTF8String: message.as_ptr()];
        let cancel: Retained<AnyObject> =
            msg_send![string_class, stringWithUTF8String: c"Cancel".as_ptr()];
        let button: Retained<AnyObject> =
            msg_send![string_class, stringWithUTF8String: button.as_ptr()];
        let _: () = msg_send![&alert, setMessageText: &*message];
        let _: Retained<AnyObject> = msg_send![&alert, addButtonWithTitle: &*cancel];
        let _: Retained<AnyObject> = msg_send![&alert, addButtonWithTitle: &*button];
        let response: isize = msg_send![&alert, runModal];
        response == 1001
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn confirm(origin: &str, save: bool) -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBoxW(
            owner: *mut std::ffi::c_void,
            text: *const u16,
            title: *const u16,
            style: u32,
        ) -> i32;
        fn GetActiveWindow() -> *mut std::ffi::c_void;
    }
    let action = if save { "Save login" } else { "Fill login" };
    let message: Vec<_> = format!("{action} for {origin}?")
        .encode_utf16()
        .chain([0])
        .collect();
    let title: Vec<_> = "Ownbrowse Passwords".encode_utf16().chain([0]).collect();
    let owner = unsafe { GetActiveWindow() };
    if owner.is_null() {
        return false;
    }
    // OK/Cancel, caution icon, with Cancel as the default.
    unsafe { MessageBoxW(owner, message.as_ptr(), title.as_ptr(), 0x131) == 1 }
}

#[cfg(target_os = "linux")]
pub(crate) fn confirm(origin: &str, save: bool) -> bool {
    use std::process::{Command, Stdio};
    let action = if save { "Save login" } else { "Fill login" };
    Command::new("/usr/bin/zenity")
        .args([
            "--question",
            "--title=Ownbrowse Passwords",
            "--default-cancel",
            "--no-markup",
            "--timeout=30",
            "--text",
        ])
        .arg(format!("{action} for {origin}?"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

const READY: &str = "ownbrowse:vault:ready";
const CAPTURE: &str = "ownbrowse:vault:capture";
const CAPTURED: &str = "ownbrowse:vault:captured";
const SUBMITTED: &str = "ownbrowse:vault:submitted";
const FILL: &str = "ownbrowse:vault:fill";
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Target {
    browser: i32,
    frame: String,
    origin: String,
    token: String,
}

impl Target {
    pub(crate) fn origin(&self) -> &str {
        &self.origin
    }

    fn matches(&self, other: &Self) -> bool {
        self == other
    }

    fn from_frame(browser: &Browser, frame: &Frame, token: String) -> Option<Self> {
        let id = frame_id(frame);
        if frame.is_main() == 0
            || frame.is_valid() == 0
            || !browser
                .main_frame()
                .is_some_and(|main| frame_id(&main) == id)
        {
            return None;
        }
        let origin = origin_of(&CefString::from(&frame.url()).to_string())?;
        if origin.len() > 2048 {
            return None;
        }
        Some(Self {
            browser: browser.identifier(),
            frame: id,
            origin,
            token,
        })
    }
}

fn frame_id(frame: &Frame) -> String {
    CefString::from(&frame.identifier()).to_string()
}

fn valid_token(token: &str) -> bool {
    token.len() == 32
        && token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn token() -> Option<String> {
    let mut bytes = [0u8; 16];
    SystemRandom::new().fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn valid_field(field: &str) -> bool {
    field.encode_utf16().count() <= 1024 && !field.bytes().any(|b| b.is_ascii_control())
}

fn captured(username: String, password: String) -> Option<Login> {
    let mut username = Zeroizing::new(username);
    let mut password = Zeroizing::new(password);
    if password.is_empty() || !valid_field(&username) || !valid_field(&password) {
        return None;
    }
    Some(Login {
        username: std::mem::take(&mut *username),
        password: std::mem::take(&mut *password),
        note: String::new(),
    })
}

fn arg(list: &ListValue, index: usize) -> Option<String> {
    (list.get_type(index) == ValueType::STRING)
        .then(|| CefString::from(&list.string(index)).to_string())
}

fn send(frame: &Frame, to: ProcessId, name: &str, args: &[&str]) -> bool {
    let Some(mut message) = process_message_create(Some(&name.into())) else {
        return false;
    };
    let Some(list) = message.argument_list() else {
        return false;
    };
    if list.set_size(args.len()) == 0 {
        return false;
    }
    for (index, &value) in args.iter().enumerate() {
        if list.set_string(index, Some(&value.into())) == 0 {
            return false;
        }
    }
    frame.send_process_message(to, Some(&mut message));
    true
}

pub(crate) enum Action {
    Save,
    Fill,
}

pub(crate) struct Offer {
    pub(crate) target: Target,
    username: Zeroizing<String>,
    password: Zeroizing<String>,
}

pub(crate) struct Integration {
    worker: VaultWorker,
    documents: HashMap<i32, Target>,
    capture: Option<(Target, String, Instant)>,
    fill: Option<Target>,
    offer: Option<Offer>,
    busy: bool,
}

impl Integration {
    pub(crate) fn new(data_dir: PathBuf) -> io::Result<Self> {
        Ok(Self {
            worker: VaultWorker::new(data_dir)?,
            documents: HashMap::new(),
            capture: None,
            fill: None,
            offer: None,
            busy: false,
        })
    }

    pub(crate) fn invalidate(&mut self, browser_id: i32) {
        self.documents.remove(&browser_id);
        if self
            .offer
            .as_ref()
            .is_some_and(|offer| offer.target.browser == browser_id)
        {
            self.offer = None;
        }
        if self
            .capture
            .as_ref()
            .is_some_and(|(target, _, _)| target.browser == browser_id)
        {
            self.capture = None;
        }
        if self
            .fill
            .as_ref()
            .is_some_and(|target| target.browser == browser_id)
        {
            self.fill = None;
        }
    }

    pub(crate) fn cancel_delivery(&mut self) {
        self.offer = None;
        self.capture = None;
        self.fill = None;
    }

    pub(crate) fn idle_target(&self, browser: &Browser) -> Option<Target> {
        (!self.busy && self.capture.is_none())
            .then(|| self.target(browser))
            .flatten()
    }

    pub(crate) fn target(&self, browser: &Browser) -> Option<Target> {
        if browser.is_loading() != 0 {
            return None;
        }
        let known = self.documents.get(&browser.identifier())?;
        let actual = Target::from_frame(browser, &browser.main_frame()?, known.token.clone())?;
        known.matches(&actual).then_some(actual)
    }

    fn current(&self, browser: &Browser, approved: &Target) -> Option<Frame> {
        self.target(browser)?
            .matches(approved)
            .then(|| browser.main_frame())
            .flatten()
    }

    /// Called after confirmation, with the target retained from before the prompt.
    pub(crate) fn approve(&mut self, browser: &Browser, target: &Target, action: Action) -> bool {
        if self.busy || self.capture.is_some() {
            return false;
        }
        let Some(frame) = self.current(browser, target) else {
            return false;
        };
        match action {
            Action::Save => {
                let Some(request) = token() else { return false };
                if !send(
                    &frame,
                    ProcessId::RENDERER,
                    CAPTURE,
                    &[&target.token, &request],
                ) {
                    return false;
                }
                self.capture = Some((target.clone(), request, Instant::now() + CAPTURE_TIMEOUT));
            }
            Action::Fill => {
                if self
                    .worker
                    .submit(Operation::Fetch(target.origin.clone()))
                    .is_err()
                {
                    return false;
                }
                self.busy = true;
                self.fill = Some(target.clone());
            }
        }
        true
    }

    pub(crate) fn take_offer(&mut self, browser: &Browser) -> Option<Offer> {
        let offer = self.offer.take()?;
        self.current(browser, &offer.target)?;
        Some(offer)
    }

    pub(crate) fn approve_offer(&mut self, browser: &Browser, mut offer: Offer) -> bool {
        if self.busy || self.capture.is_some() || self.current(browser, &offer.target).is_none() {
            return false;
        }
        let login = Login {
            username: std::mem::take(&mut *offer.username),
            password: std::mem::take(&mut *offer.password),
            note: String::new(),
        };
        self.busy = self
            .worker
            .submit(Operation::Save(offer.target.origin, login))
            .is_ok();
        self.busy
    }

    /// Call only for normal content browsers, never the shell or private spaces.
    pub(crate) fn on_message(
        &mut self,
        browser: &Browser,
        frame: &Frame,
        source: ProcessId,
        message: &ProcessMessage,
        active: bool,
        schedule_offer: impl FnOnce() -> bool,
    ) -> bool {
        let name = CefString::from(&message.name()).to_string();
        if !matches!(name.as_str(), READY | CAPTURED | SUBMITTED) {
            return false;
        }
        if source != ProcessId::RENDERER {
            return true;
        }
        let Some(args) = message.argument_list() else {
            return true;
        };
        if args.size()
            != match name.as_str() {
                READY => 1,
                SUBMITTED => 3,
                _ => 4,
            }
        {
            return true;
        }
        let Some(token) = arg(&args, 0).filter(|token| valid_token(token)) else {
            return true;
        };
        let Some(actual) = Target::from_frame(browser, frame, token) else {
            return true;
        };
        if name == READY {
            self.documents.insert(actual.browser, actual);
        } else if name == SUBMITTED {
            if active
                && self.offer.is_none()
                && self
                    .idle_target(browser)
                    .is_some_and(|target| target.matches(&actual))
                && let (Some(username), Some(password)) = (arg(&args, 1), arg(&args, 2))
                && let Some(login) = captured(username, password)
            {
                let offer = Offer {
                    target: actual,
                    username: Zeroizing::new(login.username),
                    password: Zeroizing::new(login.password),
                };
                if schedule_offer() {
                    self.offer = Some(offer);
                }
            }
        } else if active
            && self.current(browser, &actual).is_some()
            && let Some((approved, request, deadline)) = &self.capture
            && approved.matches(&actual)
            && Instant::now() < *deadline
            && arg(&args, 1).as_ref() == Some(request)
        {
            self.capture = None;
            if let (Some(username), Some(password)) = (arg(&args, 2), arg(&args, 3))
                && let Some(login) = captured(username, password)
            {
                self.busy = self
                    .worker
                    .submit(Operation::Save(actual.origin, login))
                    .is_ok();
            }
        }
        true
    }

    /// Drain the trusted worker on the browser UI thread, rechecking the active document.
    pub(crate) fn poll(&mut self, active: Option<&Browser>) -> bool {
        if self.capture.as_ref().is_some_and(|(target, _, deadline)| {
            Instant::now() >= *deadline
                || active
                    .and_then(|browser| self.current(browser, target))
                    .is_none()
        }) {
            self.capture = None;
        }
        if self.fill.as_ref().is_some_and(|target| {
            active
                .and_then(|browser| self.current(browser, target))
                .is_none()
        }) {
            self.fill = None;
        }
        let Some(result) = self.worker.take() else {
            return self.busy || self.capture.is_some();
        };
        self.busy = false;
        let approved = self.fill.take();
        if let Ok(Outcome::Fetched(Some(login))) = result {
            let username = Zeroizing::new(login.username);
            let password = Zeroizing::new(login.password);
            let _note = Zeroizing::new(login.note);
            if let (Some(target), Some(browser)) = (approved, active)
                && let Some(frame) = self.current(browser, &target)
            {
                send(
                    &frame,
                    ProcessId::RENDERER,
                    FILL,
                    &[&target.token, &username, &password],
                );
            }
        }
        false
    }
}

wrap_v8_handler! {
    struct Submit { frame: Frame, token: String }
    impl V8Handler {
        fn execute(
            &self,
            _name: Option<&CefString>,
            _object: Option<&mut V8Value>,
            arguments: Option<&[Option<V8Value>]>,
            _retval: Option<&mut Option<V8Value>>,
            _exception: Option<&mut CefString>,
        ) -> i32 {
            if let Some([Some(user), Some(pass)]) = arguments
                && user.is_string() != 0 && pass.is_string() != 0
                && let Some(login) = captured(
                    CefString::from(&user.string_value()).to_string(),
                    CefString::from(&pass.string_value()).to_string(),
                )
            {
                let username = Zeroizing::new(login.username);
                let password = Zeroizing::new(login.password);
                send(&self.frame, ProcessId::BROWSER, SUBMITTED, &[&self.token, &username, &password]);
            }
            1
        }
    }
}

struct Document {
    target: Target,
    context: V8Context,
    form: V8Value,
}

#[derive(Default)]
pub(crate) struct Renderer {
    enabled: RefCell<HashSet<i32>>,
    documents: std::rc::Rc<RefCell<HashMap<i32, Document>>>,
}

impl Renderer {
    pub(crate) fn enable(&self, browser: i32) {
        self.enabled.borrow_mut().insert(browser);
    }

    pub(crate) fn disable(&self, browser: i32) {
        self.enabled.borrow_mut().remove(&browser);
        self.documents.borrow_mut().remove(&browser);
    }

    pub(crate) fn created(&self, browser: &Browser, frame: &Frame, context: &V8Context) {
        if !self.enabled.borrow().contains(&browser.identifier()) {
            return;
        }
        let Some(target) = token().and_then(|token| Target::from_frame(browser, frame, token))
        else {
            return;
        };
        let mut form = None;
        if context.eval(Some(&FORM.into()), None, 1, Some(&mut form), None) == 0 {
            return;
        }
        let Some(form) = form.filter(|value| value.is_function() != 0) else {
            return;
        };
        // Only the early document closure receives the callback, never the page global.
        let callback = v8_value_create_function(
            Some(&"ownbrowseSubmit".into()),
            Some(&mut Submit::new(frame.clone(), target.token.clone())),
        );
        let Some(form) = form
            .execute_function_with_context(Some(&mut context.clone()), None, Some(&[callback]))
            .filter(|value| value.is_function() != 0)
        else {
            return;
        };
        send(frame, ProcessId::BROWSER, READY, &[&target.token]);
        self.documents.borrow_mut().insert(
            target.browser,
            Document {
                target,
                context: context.clone(),
                form,
            },
        );
    }

    pub(crate) fn released(&self, browser: &Browser, _frame: &Frame, context: &V8Context) {
        let id = browser.identifier();
        let mut documents = self.documents.borrow_mut();
        if documents
            .get(&id)
            .is_some_and(|doc| context.is_same(Some(&mut doc.context.clone())) != 0)
        {
            documents.remove(&id);
        }
    }

    pub(crate) fn on_message(
        &self,
        browser: &Browser,
        frame: &Frame,
        source: ProcessId,
        message: &ProcessMessage,
    ) -> bool {
        let name = CefString::from(&message.name()).to_string();
        if !matches!(name.as_str(), CAPTURE | FILL) {
            return false;
        }
        if source != ProcessId::BROWSER {
            return true;
        }
        let Some(args) = message.argument_list() else {
            return true;
        };
        if (name == CAPTURE && args.size() != 2) || (name == FILL && args.size() != 3) {
            return true;
        }
        let Some(token) = arg(&args, 0).filter(|token| valid_token(token)) else {
            return true;
        };
        let Some(actual) = Target::from_frame(browser, frame, token) else {
            return true;
        };
        let (mut context, form) = {
            let documents = self.documents.borrow();
            let Some(doc) = documents
                .get(&actual.browser)
                .filter(|doc| doc.target.matches(&actual))
            else {
                return true;
            };
            (doc.context.clone(), doc.form.clone())
        };
        if context.is_valid() == 0
            || !frame
                .v8_context()
                .is_some_and(|live| live.is_same(Some(&mut context)) != 0)
        {
            return true;
        }
        if name == CAPTURE {
            let Some(request) = arg(&args, 1).filter(|request| valid_token(request)) else {
                return true;
            };
            let values = form.execute_function_with_context(Some(&mut context), None, None);
            if let Some(values) =
                values.filter(|values| values.is_array() != 0 && values.array_length() == 2)
                && let (Some(user), Some(pass)) = (values.value_byindex(0), values.value_byindex(1))
                && user.is_string() != 0
                && pass.is_string() != 0
                && let Some(login) = captured(
                    CefString::from(&user.string_value()).to_string(),
                    CefString::from(&pass.string_value()).to_string(),
                )
            {
                let username = Zeroizing::new(login.username);
                let password = Zeroizing::new(login.password);
                send(
                    frame,
                    ProcessId::BROWSER,
                    CAPTURED,
                    &[&actual.token, &request, &username, &password],
                );
            }
        } else if let (Some(user), Some(pass)) = (arg(&args, 1), arg(&args, 2))
            && let Some(login) = captured(user, pass)
        {
            let username = Zeroizing::new(login.username);
            let password = Zeroizing::new(login.password);
            // Pass V8 arguments, not JavaScript source containing credentials.
            let arguments = [
                v8_value_create_string(Some(&username.as_str().into())),
                v8_value_create_string(Some(&password.as_str().into())),
            ];
            if arguments.iter().all(Option::is_some) {
                form.execute_function_with_context(Some(&mut context), None, Some(&arguments));
            }
        }
        true
    }
}

// Evaluated when the V8 context is created, before page scripts can replace DOM methods.
const FORM: &str = r#"
(offer => {
    const doc = document;
    const call = Reflect.apply;
    const getter = (prototype, name) => Object.getOwnPropertyDescriptor(prototype, name).get;
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    const form = getter(HTMLInputElement.prototype, 'form');
    const type = getter(HTMLInputElement.prototype, 'type');
    const disabled = getter(HTMLInputElement.prototype, 'disabled');
    const readOnly = getter(HTMLInputElement.prototype, 'readOnly');
    const autocomplete = getter(HTMLInputElement.prototype, 'autocomplete');
    const query = Document.prototype.querySelectorAll;
    const item = NodeList.prototype.item;
    const length = getter(NodeList.prototype, 'length');
    const matches = Element.prototype.matches;
    const rects = Element.prototype.getClientRects;
    const dispatch = EventTarget.prototype.dispatchEvent;
    const style = window.getComputedStyle.bind(window);
    const property = CSSStyleDeclaration.prototype.getPropertyValue;
    const EventCtor = Event;
    const visible = (el) => call(rects, el, []).length > 0
        && call(matches, el, [':not(:disabled)'])
        && !call(disabled, el, []) && !call(readOnly, el, [])
        && call(property, style(el), ['visibility']) === 'visible';
    const fields = (submitted, args) => {
        const all = call(query, doc, ['input[type="password"]']);
        if (call(length, all, []) !== 1) return;
        const pass = call(item, all, [0]);
        const owner = call(form, pass, []);
        if (!owner || (submitted && submitted !== owner) || !visible(pass) || call(autocomplete, pass, []) === 'new-password') return;
        let user, fallback, ambiguous = false;
        const inputs = call(query, doc, ['input']);
        for (let i = 0, n = call(length, inputs, []); i < n; i++) {
            const el = call(item, inputs, [i]);
            if (call(form, el, []) !== owner) continue;
            const kind = call(type, el, []);
            if ((kind !== 'text' && kind !== 'email') || !visible(el)) continue;
            if (call(autocomplete, el, []) === 'username') {
                if (user) return;
                user = el;
            } else if (fallback) {
                ambiguous = true;
            } else {
                fallback = el;
            }
        }
        if (!user && ambiguous) return;
        user ||= fallback;
        if (!args.length) {
            const username = user ? call(value.get, user, []) : '';
            const password = call(value.get, pass, []);
            if (username.length <= 1024 && password.length <= 1024) return [username, password];
        } else {
            if (user) call(value.set, user, [args[0]]);
            call(value.set, pass, [args[1]]);
            const notify = (el) => {
                call(dispatch, el, [new EventCtor('input', {bubbles: true})]);
                call(dispatch, el, [new EventCtor('change', {bubbles: true})]);
            };
            notify(pass);
            if (user) notify(user);
        }
    };
    if (offer && typeof UserActivation === 'function') {
        const active = getter(UserActivation.prototype, 'isActive');
        const activation = navigator.userActivation;
        const target = getter(Event.prototype, 'target');
        const invalid = RegExp.prototype.test.bind(/[\x00-\x1f\x7f]/);
        call(EventTarget.prototype.addEventListener, doc, ['submit', event => {
            if (!event.isTrusted || !activation || !call(active, activation, [])) return;
            const owner = call(target, event, []);
            if (!owner) return;
            const values = fields(owner, []);
            if (values && values[1] && !invalid(values[0]) && !invalid(values[1])) {
                offer(values[0], values[1]);
            }
        }, true]);
    }
    return (...args) => fields(null, args);
})
"#;
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_is_bound_to_the_exact_document() {
        let original = Target {
            browser: 1,
            frame: "frame".into(),
            origin: "https://example.test".into(),
            token: "0123456789abcdef0123456789abcdef".into(),
        };
        assert!(original.matches(&original));
        for other in [
            Target {
                browser: 2,
                ..original.clone()
            },
            Target {
                frame: "other".into(),
                ..original.clone()
            },
            Target {
                origin: "https://example.test:444".into(),
                ..original.clone()
            },
            Target {
                token: "fedcba9876543210fedcba9876543210".into(),
                ..original.clone()
            },
        ] {
            assert!(!original.matches(&other));
        }
    }

    #[test]
    fn malformed_tokens_and_sensitive_fields_are_rejected() {
        assert!(valid_token("abcdef0123456789abcdef0123456789"));
        assert!(!valid_token("ABCDEF0123456789ABCDEF0123456789"));
        assert!(!valid_token("short"));
        assert!(captured("synthetic".into(), "fixture".into()).is_some());
        assert!(captured(String::new(), String::new()).is_none());
        assert!(captured(String::new(), "fixture\n".into()).is_none());
        assert!(captured(String::new(), "😀".repeat(513)).is_none());
    }
}
