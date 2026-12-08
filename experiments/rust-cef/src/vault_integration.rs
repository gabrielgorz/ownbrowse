//! Document-scoped vault transport. Only trusted native UI may call approve.
use crate::{
    vault::{Login, origin_of},
    vault_worker::{Operation, Outcome, Summary, VaultWorker},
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

const CONTROL: &str = "ownbrowse:vault:control";
const FORM_STATE: &str = "ownbrowse:vault:form";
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

fn take_departing_submit(
    departing: &mut Option<(Target, Instant)>,
    name: &str,
    target: &Target,
    active: bool,
) -> bool {
    active
        && name == SUBMITTED
        && departing
            .take_if(|(known, until)| known == target && Instant::now() < *until)
            .is_some()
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

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Request {
    Open {},
    State {},
    Enabled {
        value: bool,
    },
    Forget {
        origin: String,
    },
    Choose {
        id: String,
        document: String,
    },
    Answer {
        offer: String,
        choice: Choice,
    },
    Reveal {
        id: String,
    },
    Copy {
        id: String,
    },
    Remove {
        id: String,
    },
    Edit {
        id: String,
        username: String,
        password: String,
        note: Option<String>,
    },
    PickImport {},
    PickExport {},
    Import {},
    CancelImport {},
}

#[derive(serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Choice {
    Save,
    Later,
    Never,
}

struct Offer {
    target: Target,
    id: String,
    login: Login,
    update: bool,
}

pub(crate) enum Delivery {
    Fill(Target),
    Reveal(i32),
    Copy(i32),
}

pub(crate) struct Integration {
    worker: VaultWorker,
    policy: crate::vault_settings::Policy,
    documents: HashMap<i32, (Target, Frame)>,
    departing_submit: Option<(Target, Instant)>,
    forms: HashSet<i32>,
    index: Option<Vec<Summary>>,
    capture: Option<(Target, String, Instant)>,
    inspecting: Option<Target>,
    queued: Option<(Target, Login)>,
    offer: Option<Offer>,
    delivery: Option<Delivery>,
    picker: Option<(bool, std::sync::mpsc::Receiver<Option<PathBuf>>)>,
    preview_waiting: bool,
    preview: Option<crate::vault_csv::Preview>,
    busy: bool,
    error: Option<&'static str>,
}

impl Integration {
    pub(crate) fn new(data_dir: PathBuf, enabled: bool) -> io::Result<Self> {
        let mut policy = crate::vault_settings::Policy::load(&data_dir)?;
        policy.settings.password_manager = enabled;
        Ok(Self {
            policy,
            index: (!data_dir.join("cef-vault.json").try_exists()?).then(Vec::new),
            worker: VaultWorker::new(data_dir)?,
            documents: HashMap::new(),
            departing_submit: None,
            forms: HashSet::new(),
            capture: None,
            inspecting: None,
            queued: None,
            offer: None,
            delivery: None,
            picker: None,
            preview_waiting: false,
            preview: None,
            busy: false,
            error: None,
        })
    }

    fn may_capture(&self, target: &Target) -> bool {
        self.policy.settings.password_manager
            && !self.policy.settings.never.contains(&target.origin)
    }

    fn arm(&self, target: &Target, frame: &Frame) {
        send(
            frame,
            ProcessId::RENDERER,
            CONTROL,
            &[
                &target.token,
                if !self.policy.settings.password_manager {
                    "off"
                } else if self.may_capture(target) {
                    "on"
                } else {
                    "fill"
                },
            ],
        );
    }

    pub fn invalidate(&mut self, browser: i32, destination: Option<&str>) {
        let previous = self.documents.remove(&browser);
        self.forms.remove(&browser);
        let origin = destination.and_then(origin_of);
        if self
            .departing_submit
            .as_ref()
            .is_some_and(|(t, _)| t.browser == browser)
        {
            self.departing_submit = None;
        }
        // BeforeBrowse can run before the renderer's submit IPC for the outgoing document.
        if let Some((target, _)) = previous.filter(|(t, _)| Some(&t.origin) == origin.as_ref()) {
            self.departing_submit = Some((target, Instant::now() + CAPTURE_TIMEOUT));
        }
        let departing = |t: &Target| t.browser == browser && Some(&t.origin) != origin.as_ref();
        if self.offer.as_ref().is_some_and(|o| departing(&o.target)) {
            self.offer = None;
        }
        if self.queued.as_ref().is_some_and(|(t, _)| departing(t)) {
            self.queued = None;
        }
        if self.inspecting.as_ref().is_some_and(departing) {
            self.inspecting = None;
        }
        if self
            .capture
            .as_ref()
            .is_some_and(|(t, _, _)| t.browser == browser)
        {
            self.capture = None;
        }
        if matches!(&self.delivery, Some(Delivery::Fill(t)) if t.browser == browser) {
            self.delivery = None;
        }
    }

    pub fn cancel_delivery(&mut self) {
        self.departing_submit = None;
        self.offer = None;
        self.inspecting = None;
        self.queued = None;
        self.capture = None;
        self.preview_waiting = false;
        self.delivery = None;
        self.preview = None;
        self.picker = None;
    }

    pub fn target(&self, browser: &Browser) -> Option<Target> {
        if browser.is_loading() != 0 || !self.policy.settings.password_manager {
            return None;
        }
        let (known, _) = self.documents.get(&browser.identifier())?;
        let actual = Target::from_frame(browser, &browser.main_frame()?, known.token.clone())?;
        known.matches(&actual).then_some(actual)
    }

    fn submit(&mut self, operation: Operation) -> Result<(), &'static str> {
        self.worker
            .submit(operation)
            .map_err(|_| "Password manager busy")?;
        self.busy = true;
        self.error = None;
        Ok(())
    }

    fn same_origin(browser: &Browser, t: &Target) -> bool {
        t.browser == browser.identifier()
            && browser
                .main_frame()
                .and_then(|f| origin_of(&CefString::from(&f.url()).to_string()))
                .as_ref()
                == Some(&t.origin)
    }

    pub fn hint(&self, browser: &Browser) -> serde_json::Value {
        let offer = self
            .offer
            .as_ref()
            .filter(|o| Self::same_origin(browser, &o.target))
            .map(|o| serde_json::json!({"id":o.id, "origin":o.target.origin, "update":o.update}));
        let target = self
            .target(browser)
            .filter(|_| self.forms.contains(&browser.identifier()));
        let choices: Vec<_> = self
            .index
            .iter()
            .flatten()
            .filter(|row| target.as_ref().is_some_and(|t| t.origin == row.origin))
            .collect();
        serde_json::json!({"offer":offer,"error":self.error,"choices":choices,"document":target.map(|t|t.token)})
    }

    pub fn state(&self, browser: &Browser) -> serde_json::Value {
        serde_json::json!({"available": self.target(browser).is_some(), "enabled":self.policy.settings.password_manager,
            "entries":self.index,"never":self.policy.settings.never, "busy":self.busy || self.picker.is_some(), "failed":self.error.is_some(), "error":self.error,
            "hint":self.hint(browser), "preview": self.preview.as_ref().map(|p| [p.rows.len(),p.duplicates,p.invalid])})
    }

    pub fn set_enabled(&mut self, enabled: bool) {
        self.policy.settings.password_manager = enabled;
        self.cancel_delivery();
        for (target, frame) in self.documents.values() {
            self.arm(target, frame);
        }
    }

    pub fn copy_failed(&mut self) {
        self.error = Some("operation");
    }

    pub fn single_choice(&self, browser: &Browser) -> Option<Request> {
        let target = self.target(browser)?;
        let mut rows = self
            .index
            .as_ref()?
            .iter()
            .filter(|r| r.origin == target.origin);
        let row = rows.next()?;
        rows.next().is_none().then(|| Request::Choose {
            id: row.id.clone(),
            document: target.token,
        })
    }

    fn row(&self, id: &str) -> Result<&Summary, &'static str> {
        self.index
            .iter()
            .flatten()
            .find(|r| r.id == id)
            .ok_or("Login unavailable")
    }

    pub fn confirmation(
        &self,
        browser: &Browser,
        request: &Request,
    ) -> Result<Option<(&'static str, String)>, &'static str> {
        let label = |id: &str| {
            self.row(id)
                .map(|r| format!("{} · {}", r.origin, r.username))
        };
        Ok(Some(match request {
            Request::Choose { id, document } => {
                let target = self.target(browser).ok_or("Login unavailable")?;
                let row = self.row(id)?;
                if document != &target.token
                    || row.origin != target.origin
                    || !self.forms.contains(&target.browser)
                {
                    return Err("Login unavailable");
                }
                ("Fill login", label(id)?)
            }
            Request::Answer { offer, choice } if *choice != Choice::Later => {
                let o = self
                    .offer
                    .as_ref()
                    .filter(|o| &o.id == offer && Self::same_origin(browser, &o.target))
                    .ok_or("Offer expired")?;
                (
                    if *choice == Choice::Never {
                        "Never save"
                    } else if o.update {
                        "Update login"
                    } else {
                        "Save login"
                    },
                    format!("{} · {}", o.target.origin, o.login.username),
                )
            }
            Request::Reveal { id } => ("Reveal password", label(id)?),
            Request::Copy { id } => ("Copy password", label(id)?),
            Request::Remove { id } => ("Delete login permanently", label(id)?),
            Request::Edit { id, .. } => ("Edit login", label(id)?),
            Request::PickExport {} => ("Export passwords as a plaintext CSV", String::new()),
            Request::Import {} => (
                "Import logins",
                self.preview
                    .as_ref()
                    .ok_or("No preview")?
                    .rows
                    .len()
                    .to_string(),
            ),
            _ => return Ok(None),
        }))
    }

    pub fn manage(&mut self, browser: &Browser, request: Request) -> Result<(), &'static str> {
        self.confirmation(browser, &request)?; // Recheck after native modal dispatch.
        let policy_error = |_| "Could not save password preferences";
        match request {
            Request::State {} => {}
            Request::Open {} => {
                if !self.busy {
                    self.submit(Operation::List)?;
                }
            }
            Request::Enabled { .. } => {} // Persisted by the canonical preferences handler.
            Request::Forget { origin } => {
                if !self.policy.settings.never.contains(&origin) {
                    return Err("Unknown exception");
                }
                self.policy
                    .update(|s| {
                        s.never.remove(&origin);
                    })
                    .map_err(policy_error)?;
                for (target, frame) in self.documents.values() {
                    self.arm(target, frame);
                }
            }
            Request::Answer { offer, choice } => {
                if !self.offer.as_ref().is_some_and(|o| {
                    o.id == offer
                        && Self::same_origin(browser, &o.target)
                        && self.may_capture(&o.target)
                }) {
                    return Err("Offer expired");
                }
                let o = self.offer.take().unwrap();
                match choice {
                    Choice::Save => self.submit(Operation::Save(o.target.origin, o.login))?,
                    Choice::Never => {
                        self.policy
                            .update(|s| {
                                s.never.insert(o.target.origin);
                            })
                            .map_err(policy_error)?;
                        for (target, frame) in self.documents.values() {
                            self.arm(target, frame);
                        }
                    }
                    Choice::Later => {}
                }
            }
            Request::Choose { id, .. } => {
                let target = self.target(browser).ok_or("Login unavailable")?;
                self.submit(Operation::Fetch(id, target.origin.clone()))?;
                self.delivery = Some(Delivery::Fill(target));
            }
            Request::Reveal { ref id } | Request::Copy { ref id } => {
                self.submit(Operation::Fetch(id.clone(), self.row(id)?.origin.clone()))?;
                self.delivery = Some(if matches!(request, Request::Copy { .. }) {
                    Delivery::Copy(browser.identifier())
                } else {
                    Delivery::Reveal(browser.identifier())
                });
            }
            Request::Remove { id } => {
                self.submit(Operation::Delete(id.clone(), self.row(&id)?.origin.clone()))?
            }
            Request::Edit {
                id,
                username,
                password,
                note,
            } => {
                if !valid_field(&username)
                    || !valid_field(&password)
                    || note.as_ref().is_some_and(|n| !valid_field(n))
                {
                    return Err("Invalid login");
                }
                self.submit(Operation::Edit(
                    id.clone(),
                    self.row(&id)?.origin.clone(),
                    username,
                    password,
                    note,
                ))?;
            }
            Request::PickExport {} | Request::PickImport {} => {
                if self.busy || self.picker.is_some() {
                    return Err("Password manager busy");
                }
                let export = matches!(request, Request::PickExport {});
                self.preview = None;
                self.error = None;
                let (tx, rx) = std::sync::mpsc::channel();
                self.picker = Some((export, rx));
                crate::vault_dialog::pick(&browser.host().ok_or("Window unavailable")?, export, tx);
            }
            Request::Import {} => {
                if self.busy {
                    return Err("Password manager busy");
                }
                let preview = self.preview.take().ok_or("No preview")?;
                self.submit(Operation::Import(preview.rows))?;
            }
            Request::CancelImport {} => {
                self.preview_waiting = false;
                self.preview = None;
            }
        }
        Ok(())
    }

    pub fn capture(&mut self, browser: &Browser) -> bool {
        let Some(target) = self.target(browser) else {
            return false;
        };
        let Some(frame) = browser.main_frame() else {
            return false;
        };
        let Some(request) = token() else { return false };
        if self.busy
            || self.capture.is_some()
            || !self.may_capture(&target)
            || !send(
                &frame,
                ProcessId::RENDERER,
                CAPTURE,
                &[&target.token, &request],
            )
        {
            return false;
        }
        self.capture = Some((target, request, Instant::now() + CAPTURE_TIMEOUT));
        true
    }

    pub fn on_message(
        &mut self,
        browser: &Browser,
        frame: &Frame,
        source: ProcessId,
        message: &ProcessMessage,
        active: bool,
    ) -> bool {
        let name = CefString::from(&message.name()).to_string();
        let size = match name.as_str() {
            READY => 1,
            FORM_STATE => 2,
            SUBMITTED => 3,
            CAPTURED => 4,
            _ => return false,
        };
        if source != ProcessId::RENDERER {
            return true;
        }
        let Some(args) = message.argument_list().filter(|a| a.size() == size) else {
            return true;
        };
        let Some(target) = arg(&args, 0)
            .filter(|s| valid_token(s))
            .and_then(|t| Target::from_frame(browser, frame, t))
        else {
            return true;
        };
        if name == READY {
            self.arm(&target, frame);
            self.forms.remove(&target.browser);
            self.documents
                .insert(target.browser, (target, frame.clone()));
            return true;
        }
        let current = self
            .documents
            .get(&target.browser)
            .is_some_and(|(known, _)| known == &target);
        if !current && !take_departing_submit(&mut self.departing_submit, &name, &target, active) {
            return true;
        }
        if name == FORM_STATE {
            if arg(&args, 1).as_deref() == Some("yes") {
                self.forms.insert(target.browser);
            } else {
                self.forms.remove(&target.browser);
            }
            return true;
        }
        if !active || !self.may_capture(&target) {
            return true;
        }
        let user = if name == CAPTURED {
            if !self.capture.as_ref().is_some_and(|(t, r, time)| {
                t == &target && Instant::now() < *time && arg(&args, 1).as_ref() == Some(r)
            }) {
                return true;
            }
            self.capture = None;
            2
        } else {
            1
        };
        if let (Some(u), Some(p)) = (arg(&args, user), arg(&args, user + 1))
            && let Some(login) = captured(u, p)
        {
            self.offer = None;
            self.queued = Some((target, login));
        }
        true
    }

    // Modal UI is performed by the host after releasing its RefCell borrow.
    pub fn poll(&mut self, active: Option<&Browser>) -> Option<(bool, Zeroizing<String>)> {
        if self
            .capture
            .as_ref()
            .is_some_and(|(_, _, time)| Instant::now() >= *time)
        {
            self.capture = None;
        }
        if let Some((export, rx)) = &self.picker {
            match rx.try_recv() {
                Ok(Some(path)) if active.is_some() => {
                    let op = if *export {
                        Operation::Export(path)
                    } else {
                        Operation::Preview(path)
                    };
                    self.preview_waiting = !*export;
                    self.picker = None;
                    if self.submit(op).is_err() {
                        self.error = Some("operation");
                    }
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => {}
                _ => self.picker = None,
            }
        }
        let Some(result) = self.worker.take() else {
            if !self.busy
                && let Some((target, login)) = self.queued.take()
                && active.is_some_and(|b| Self::same_origin(b, &target))
                && self.may_capture(&target)
                && self
                    .submit(Operation::Inspect(target.origin.clone(), login))
                    .is_ok()
            {
                self.inspecting = Some(target);
            }
            if self.index.is_none()
                && !self.busy
                && self.error.is_none()
                && active.is_some_and(|b| {
                    self.policy.settings.password_manager && self.forms.contains(&b.identifier())
                })
            {
                let _ = self.submit(Operation::List);
            }
            return None;
        };
        self.busy = false;
        let inspect = self.inspecting.take();
        let delivery = self.delivery.take();
        match result {
            Ok(Outcome::Listed(rows)) => self.index = Some(rows),
            Ok(Outcome::Done) => {
                self.index = None;
                let _ = self.submit(Operation::List);
            }
            Ok(Outcome::Offer(Some((login, update)))) => {
                if self.queued.is_none()
                    && let Some(target) = inspect
                    && active.is_some_and(|b| Self::same_origin(b, &target))
                    && self.may_capture(&target)
                    && let Some(id) = token()
                {
                    self.offer = Some(Offer {
                        target,
                        id,
                        login,
                        update,
                    });
                }
            }
            Ok(Outcome::Preview(p)) if active.is_some() && self.preview_waiting => {
                self.preview = Some(p)
            }
            Ok(Outcome::Fetched(Some(mut login))) => match (delivery, active) {
                (Some(Delivery::Fill(t)), Some(b))
                    if self.target(b).as_ref() == Some(&t) && self.forms.contains(&t.browser) =>
                {
                    if let Some(frame) = b.main_frame() {
                        send(
                            &frame,
                            ProcessId::RENDERER,
                            FILL,
                            &[&t.token, &login.username, &login.password],
                        );
                    }
                }
                (Some(Delivery::Reveal(id)), Some(b)) if b.identifier() == id => {
                    return Some((false, Zeroizing::new(std::mem::take(&mut login.password))));
                }
                (Some(Delivery::Copy(id)), Some(b)) if b.identifier() == id => {
                    return Some((true, Zeroizing::new(std::mem::take(&mut login.password))));
                }
                _ => {}
            },
            Err(error) => {
                self.error = Some(match error {
                    crate::vault::Error::Unavailable => "unavailable",
                    crate::vault::Error::Corrupt => "corrupt",
                    crate::vault::Error::Limit => "limit",
                    crate::vault::Error::Io(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                        "exists"
                    }
                    _ => "operation",
                })
            }
            _ => {}
        }
        None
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
            if let Some([Some(state)]) = arguments && state.is_bool() != 0 {
                send(&self.frame, ProcessId::BROWSER, FORM_STATE, &[&self.token, if state.bool_value() != 0 { "yes" } else { "no" }]);
            } else if let Some([Some(user), Some(pass)]) = arguments
                && user.is_string() != 0 && pass.is_string() != 0
                && let Some(login) = captured(
                    CefString::from(&user.string_value()).to_string(),
                    CefString::from(&pass.string_value()).to_string(),
                )
            {
                let username = &login.username;
                let password = &login.password;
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
    enabled: RefCell<HashMap<i32, Browser>>,
    documents: RefCell<HashMap<i32, Document>>,
}

impl Renderer {
    pub(crate) fn enable(&self, browser: &Browser) {
        self.enabled
            .borrow_mut()
            .insert(browser.identifier(), browser.clone());
    }

    fn owns_instance(&self, browser: &Browser) -> bool {
        self.enabled
            .borrow()
            .get(&browser.identifier())
            .is_some_and(|current| current.is_same(Some(&mut browser.clone())) != 0)
    }

    pub(crate) fn disable(&self, browser: &Browser) {
        // CEF creates a replacement before destroying the previous browser with the same ID.
        if self.owns_instance(browser) {
            self.enabled.borrow_mut().remove(&browser.identifier());
            self.documents.borrow_mut().remove(&browser.identifier());
        }
    }

    pub(crate) fn created(&self, browser: &Browser, frame: &Frame, context: &V8Context) {
        if !self.owns_instance(browser) {
            return;
        }
        let Some(target) = token().and_then(|token| Target::from_frame(browser, frame, token))
        else {
            return;
        };
        let mut form = None;
        let mut exception = None;
        if context.eval(
            Some(&FORM.into()),
            Some(&"ownbrowse-vault-form".into()),
            1,
            Some(&mut form),
            Some(&mut exception),
        ) == 0
        {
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
        if !matches!(name.as_str(), CAPTURE | FILL | CONTROL) {
            return false;
        }
        if source != ProcessId::BROWSER {
            return true;
        }
        let Some(args) = message.argument_list() else {
            return true;
        };
        if (name != FILL && args.size() != 2) || (name == FILL && args.size() != 3) {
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
        if name == CONTROL {
            let mode = arg(&args, 1).unwrap_or_default();
            let value = v8_value_create_string(Some(&mode.as_str().into()));
            form.execute_function_with_context(Some(&mut context), None, Some(&[value]));
        } else if name == CAPTURE {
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
                let username = &login.username;
                let password = &login.password;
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
            let username = &login.username;
            let password = &login.password;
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
    let mode = "off";
    const fields = (submitted, args, probe = false) => {
        const all = call(query, doc, ['input[type="password"]']);
        let pass;
        for (let i = 0, n = call(length, all, []); i < n; i++) {
            const field = call(item, all, [i]);
            if ((submitted && call(form, field, []) !== submitted) || !visible(field)) continue;
            if (pass) return;
            pass = field;
        }
        if (!pass || call(autocomplete, pass, []) === 'new-password') return;
        const owner = call(form, pass, []);
        if (!owner) return;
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
        if (probe) return !!user;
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
        const listen = EventTarget.prototype.addEventListener;
        const capture = (event, owner) => {
            if (mode !== 'on' || !event.isTrusted || !activation || !call(active, activation, []) || !owner) return;
            const values = fields(owner, []);
            if (values && values[1] && !invalid(values[0]) && !invalid(values[1])) offer(values[0], values[1]);
        };
        call(listen, doc, ['submit', event => capture(event, call(target,event,[])), true]);
        if (typeof HTMLButtonElement === 'function') {
            const closest = Element.prototype.closest;
            const owner = getter(HTMLButtonElement.prototype, 'form');
            const kind = getter(HTMLButtonElement.prototype, 'type');
            call(listen, doc, ['click', event => {
                if (!event.isTrusted || mode !== 'on') return;
                const el = call(target,event,[]);
                if (!(el instanceof Element)) return;
                const button = call(closest,el,['button,input[type="submit"],input[type="image"]']);
                if (!button) return;
                if (button instanceof HTMLButtonElement) {
                    if (call(kind,button,[]) === 'submit') capture(event,call(owner,button,[]));
                } else capture(event,call(form,button,[]));
            }, true]);
        }
    }
    let previous, scheduled = false;
    const report = () => {
        scheduled = false;
        const ready = mode !== 'off' && !!fields(null, [], true);
        if (previous !== ready) { previous = ready; offer(ready); }
    };
    if (typeof MutationObserver === 'function') {
        const next = window.requestAnimationFrame.bind(window);
        const changed = () => { if (mode !== 'off' && !scheduled) { scheduled = true; next(report); } };
        new MutationObserver(changed).observe(doc, {subtree:true, childList:true, attributes:true,
            attributeFilter:['type','form','autocomplete','hidden','disabled','readonly','class','style']});
        call(EventTarget.prototype.addEventListener, doc, ['DOMContentLoaded',changed,true]);
    }
    return (...args) => {
        if (args.length === 1) { mode = args[0]; report(); return; }
        if (mode === 'off' || (!args.length && mode !== 'on')) return;
        return fields(null, args);
    };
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
        let mut departing = Some((original.clone(), Instant::now() + CAPTURE_TIMEOUT));
        assert!(!take_departing_submit(
            &mut departing,
            CAPTURED,
            &original,
            true
        ));
        assert!(!take_departing_submit(
            &mut departing,
            SUBMITTED,
            &original,
            false
        ));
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
            assert!(!take_departing_submit(
                &mut departing,
                SUBMITTED,
                &other,
                true
            ));
        }
        assert!(take_departing_submit(
            &mut departing,
            SUBMITTED,
            &original,
            true
        ));
        assert!(!take_departing_submit(
            &mut departing,
            SUBMITTED,
            &original,
            true
        ));
        let mut expired = Some((original.clone(), Instant::now()));
        assert!(!take_departing_submit(
            &mut expired,
            SUBMITTED,
            &original,
            true
        ));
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
