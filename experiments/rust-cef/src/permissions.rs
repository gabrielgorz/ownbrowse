//! Keep one broker per request context. Call on the CEF UI thread, from the trusted host only.
//! Cancel on navigation (including reload), frame detach, browser close, and before CEF shutdown.

use cef::*;
use serde::{Deserialize, Serialize};
use std::{
    cell::{Cell, RefCell},
    io,
    path::Path,
    rc::Rc,
    sync::atomic::{AtomicU64, Ordering},
};
use url::{Host, Url};

const MAX_PENDING: usize = 5;
const MAX_REMEMBERED: usize = 256;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Camera,
    Microphone,
    Location,
    Notifications,
    Clipboard,
    MidiSysex,
}

const MEDIA: &[(MediaAccessPermissionTypes, Kind)] = &[
    (
        MediaAccessPermissionTypes::DEVICE_AUDIO_CAPTURE,
        Kind::Microphone,
    ),
    (
        MediaAccessPermissionTypes::DEVICE_VIDEO_CAPTURE,
        Kind::Camera,
    ),
];

const PROMPT: &[(PermissionRequestTypes, Kind)] = &[
    (PermissionRequestTypes::CAMERA_STREAM, Kind::Camera),
    (PermissionRequestTypes::MIC_STREAM, Kind::Microphone),
    (PermissionRequestTypes::GEOLOCATION, Kind::Location),
    (PermissionRequestTypes::NOTIFICATIONS, Kind::Notifications),
    (PermissionRequestTypes::CLIPBOARD, Kind::Clipboard),
    (PermissionRequestTypes::MIDI_SYSEX, Kind::MidiSysex),
];

fn kinds<T: Copy + IntoMask>(mut mask: u32, supported: &[(T, Kind)]) -> Option<Vec<Kind>> {
    let mut result = Vec::new();
    for &(bit, kind) in supported {
        let bit = bit.mask();
        if mask & bit != 0 {
            result.push(kind);
            mask &= !bit;
        }
    }
    (mask == 0 && !result.is_empty()).then_some(result)
}

trait IntoMask {
    fn mask(self) -> u32;
}
impl IntoMask for MediaAccessPermissionTypes {
    fn mask(self) -> u32 {
        self.get_raw() as u32
    }
}
impl IntoMask for PermissionRequestTypes {
    fn mask(self) -> u32 {
        self.get_raw() as u32
    }
}

fn origin(raw: &str, origin_only: bool) -> Option<String> {
    if raw.len() > 8192
        || raw
            .bytes()
            .any(|b| b.is_ascii_control() || b == b' ' || b == b'\\')
    {
        return None;
    }
    if origin_only {
        let (_, authority) = raw.split_once("://")?;
        let authority = authority.strip_suffix('/').unwrap_or(authority);
        if authority.is_empty() || authority.contains(['/', '?', '#', '@']) {
            return None;
        }
    }
    let url = Url::parse(raw).ok()?;
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    match (url.scheme(), url.host()?) {
        ("https", _) => (),
        ("http", Host::Domain("localhost")) => (),
        ("http", Host::Ipv4(ip)) if ip.is_loopback() => (),
        ("http", Host::Ipv6(ip)) if ip.is_loopback() => (),
        _ => return None,
    }
    Some(url.origin().ascii_serialization())
}

#[derive(Clone, Serialize)]
pub struct Prompt {
    pub id: String,
    pub browser: i32,
    pub frame: String,
    pub origin: String,
    pub permissions: Vec<Kind>,
    pub can_remember: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Answer {
    pub id: String,
    pub browser: i32,
    pub frame: String,
    pub origin: String,
    pub decision: Decision,
    pub remember: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Allow,
    Deny,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Outcome {
    Allow,
    Deny,
    Cancel,
}

struct Pending {
    prompt: Prompt,
    cef_id: Option<u64>,
    live: Box<dyn Fn() -> bool>,
    complete: Box<dyn FnOnce(Outcome)>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    origin: String,
    permissions: Vec<Kind>,
    allow: bool,
}

type Rules = crate::archive::Store<Rule>;
thread_local! { static SHARED_RULES: RefCell<Option<Rc<RefCell<Rules>>>> = const { RefCell::new(None) }; }
const RULE_FILE: &str = "cef-permissions-v1.json";

fn rules(root: &Path) -> io::Result<Rules> {
    let rules = Rules::open(root, RULE_FILE, 4 * 1024 * 1024)?;
    let mut seen = std::collections::HashSet::new();
    if rules.items.len() > MAX_REMEMBERED
        || rules.items.iter().any(|rule| {
            origin(&rule.origin, true).as_ref() != Some(&rule.origin)
                || rule.permissions.is_empty()
                || rule.permissions.len() > 6
                || !rule
                    .permissions
                    .windows(2)
                    .all(|pair| (pair[0] as u8) < pair[1] as u8)
                || !seen.insert((&rule.origin, &rule.permissions))
        })
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid site permission rules",
        ));
    }
    Ok(rules)
}

pub(crate) fn site_origin(raw: &str) -> Option<String> {
    origin(raw, false)
}

pub struct State {
    private: bool,
    closed: Cell<bool>,
    pending: RefCell<Vec<Pending>>,
    remembered: Rc<RefCell<Rules>>,
}

impl State {
    fn new(private: bool) -> Self {
        Self {
            private,
            closed: Cell::new(false),
            pending: RefCell::default(),
            remembered: Rc::default(),
        }
    }

    /// Share the returned handler among content browsers using this context only.
    /// Private browsers must use their own in-memory context, not the global context.
    pub fn for_context(
        context: RequestContext,
        private: bool,
        space_dir: Option<&Path>,
        shared: bool,
    ) -> Option<(Rc<Self>, PermissionHandler)> {
        let mut state = Self::new(private);
        if !private && shared {
            state.remembered = SHARED_RULES.with_borrow_mut(|cached| {
                if let Some(rules) = cached { return Some(rules.clone()); }
                let rules = Rc::new(RefCell::new(match space_dir { Some(dir) => rules(dir).ok()?, None => Rules::default() }));
                *cached = Some(rules.clone());
                Some(rules)
            })?;
        } else if !private && let Some(dir) = space_dir {
            state.remembered.replace(rules(dir).ok()?);
        }
        let state = Rc::new(state);
        let handler = CefPermissions::new(state.clone(), context);
        Some((state, handler))
    }

    pub(crate) fn count(&self, site: &str) -> usize {
        self.remembered
            .borrow()
            .items
            .iter()
            .filter(|rule| rule.origin == site)
            .count()
    }

    pub(crate) fn revoke(&self, site: &str) -> io::Result<()> {
        if self.private {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if self.count(site) == 0 {
            return Ok(());
        }
        self.remembered
            .borrow_mut()
            .update(|items| items.retain(|r| r.origin != site))
    }

    pub fn poll(&self) -> Vec<Prompt> {
        self.pending
            .borrow()
            .iter()
            .map(|entry| entry.prompt.clone())
            .collect()
    }

    /// active_browser is resolved by the host, never taken from the answer payload.
    pub fn answer(&self, answer: Answer, active_browser: i32) -> bool {
        let entry = {
            let mut pending = self.pending.borrow_mut();
            let Some(index) = pending.iter().position(|entry| {
                let p = &entry.prompt;
                p.id == answer.id
                    && p.browser == active_browser
                    && p.browser == answer.browser
                    && p.frame == answer.frame
                    && p.origin == answer.origin
            }) else {
                return false;
            };
            pending.remove(index)
        };

        if !(entry.live)() {
            (entry.complete)(Outcome::Cancel);
            return false;
        }
        let outcome = match answer.decision {
            Decision::Allow => Outcome::Allow,
            Decision::Deny => Outcome::Deny,
        };
        if answer.remember && !self.private {
            let mut remembered = self.remembered.borrow_mut();
            let same = |r: &Rule| {
                r.origin == entry.prompt.origin && r.permissions == entry.prompt.permissions
            };
            if remembered.items.len() >= MAX_REMEMBERED && !remembered.items.iter().any(same) {
                (entry.complete)(Outcome::Deny);
                return false;
            }
            if remembered
                .update(|rules| {
                    rules.retain(|r| !same(r));
                    rules.push(Rule {
                        origin: entry.prompt.origin.clone(),
                        permissions: entry.prompt.permissions.clone(),
                        allow: outcome == Outcome::Allow,
                    });
                })
                .is_err()
            {
                (entry.complete)(Outcome::Deny);
                return false;
            }
        }
        (entry.complete)(outcome);
        true
    }

    pub fn cancel_browser(&self, browser: i32) {
        self.cancel(|entry| entry.prompt.browser == browser);
    }

    pub fn cancel_frame(&self, browser: i32, frame: &str) {
        self.cancel(|entry| entry.prompt.browser == browser && entry.prompt.frame == frame);
    }

    pub fn shutdown(&self) {
        self.closed.set(true);

        self.cancel(|_| true);
    }

    fn cancel(&self, filter: impl FnMut(&mut Pending) -> bool) {
        let removed: Vec<_> = self.pending.borrow_mut().extract_if(.., filter).collect();
        for entry in removed {
            (entry.complete)(Outcome::Cancel);
        }
    }

    fn submit(
        &self,
        browser: i32,
        frame: String,
        origin: String,
        mut permissions: Vec<Kind>,
        cef_id: Option<u64>,
        live: Box<dyn Fn() -> bool>,
        complete: Box<dyn FnOnce(Outcome)>,
    ) {
        if self.closed.get() {
            complete(Outcome::Deny);
            return;
        }
        // Match exact bundles across both CEF entry points.
        permissions.sort_by_key(|kind| *kind as u8);
        let saved = self
            .remembered
            .borrow()
            .items
            .iter()
            .find(|rule| !self.private && rule.origin == origin && rule.permissions == permissions)
            .map(|rule| {
                if rule.allow {
                    Outcome::Allow
                } else {
                    Outcome::Deny
                }
            });
        if let Some(outcome) = saved {
            complete(if live() { outcome } else { Outcome::Cancel });
            return;
        }
        let mut pending = self.pending.borrow_mut();
        if pending.len() < MAX_PENDING
            && !cef_id.is_some_and(|id| {
                pending
                    .iter()
                    .any(|entry| entry.prompt.browser == browser && entry.cef_id == Some(id))
            })
            && let Ok(id) =
                NEXT_ID.try_update(Ordering::Relaxed, Ordering::Relaxed, |id| id.checked_add(1))
        {
            pending.push(Pending {
                prompt: Prompt {
                    id: id.to_string(),
                    browser,
                    frame,
                    origin,
                    permissions,
                    can_remember: !self.private,
                },
                cef_id,
                live,
                complete,
            });
            return;
        }
        drop(pending);
        complete(Outcome::Deny);
    }
}

fn frame_id(frame: &Frame) -> String {
    CefString::from(&frame.identifier()).to_string()
}

fn matches_frame(browser: &Browser, frame: &Frame, expected: &str) -> bool {
    browser.is_valid() != 0
        && frame.is_valid() != 0
        && frame
            .browser()
            .is_some_and(|mut owner| browser.is_same(Some(&mut owner)) != 0)
        && origin(&CefString::from(&frame.url()).to_string(), false).as_deref() == Some(expected)
}

// The generic CEF prompt supplies an origin and a browser, without a frame ID.
// Bind it to the top document only when every other frame has a distinct web origin.
fn prompt_frame(browser: &Browser, expected: &str) -> Option<Frame> {
    let main = browser.main_frame()?;
    if !matches_frame(browser, &main, expected) { return None; }
    if browser.frame_count() == 1 { return Some(main); }
    let mut ids = CefStringList::new();
    browser.frame_identifiers(Some(&mut ids));
    let main_id = frame_id(&main);
    let ids: Vec<_> = ids.into_iter().collect();
    if ids.len() != browser.frame_count() || !ids.contains(&main_id) { return None; }
    for id in ids {
        if id == main_id { continue; }
        let child = browser.frame_by_identifier(Some(&id.as_str().into()))?;
        let url = Url::parse(&CefString::from(&child.url()).to_string()).ok()?;
        if child.is_valid() == 0 || !matches!(url.scheme(), "https" | "http")
            || url.origin().ascii_serialization() == expected { return None; }
    }
    Some(main)
}

wrap_permission_handler! {
    struct CefPermissions {
        state: Rc<State>,
        context: RequestContext,
    }

    impl PermissionHandler {
        fn on_request_media_access_permission(
            &self, browser: Option<&mut Browser>, frame: Option<&mut Frame>,
            requesting_origin: Option<&CefString>, mask: u32, callback: Option<&mut MediaAccessCallback>,
        ) -> i32 {
            if let Some(callback) = callback.cloned() {
                self.enqueue(browser, frame.cloned(), requesting_origin, kinds(mask, MEDIA), None,
                    Box::new(move |outcome| match outcome {
                        Outcome::Allow => callback.cont(mask),
                        Outcome::Deny | Outcome::Cancel => callback.cancel(),
                    }));
            }
            1
        }

        fn on_show_permission_prompt(
            &self, browser: Option<&mut Browser>, id: u64,
            requesting_origin: Option<&CefString>, mask: u32, callback: Option<&mut PermissionPromptCallback>,
        ) -> i32 {
            if let Some(callback) = callback.cloned() {
                let frame = requesting_origin.and_then(|raw| origin(&raw.to_string(), true))
                    .and_then(|site| prompt_frame(browser.as_deref()?, &site));
                self.enqueue(browser, frame, requesting_origin, kinds(mask, PROMPT), Some(id),
                    Box::new(move |outcome| callback.cont(match outcome {
                        Outcome::Allow => PermissionRequestResult::ACCEPT,
                        Outcome::Deny => PermissionRequestResult::DENY,
                        Outcome::Cancel => PermissionRequestResult::IGNORE,
                    })));
            }
            1
        }

        fn on_dismiss_permission_prompt(
            &self, browser: Option<&mut Browser>, id: u64, _result: PermissionRequestResult,
        ) {
            if let Some(browser) = browser {
                // CEF already completed this callback.
                self.state.pending.borrow_mut().retain(|entry|
                    entry.prompt.browser != browser.identifier() || entry.cef_id != Some(id));
            }
        }
    }
}

impl CefPermissions {
    fn enqueue(
        &self,
        browser: Option<&mut Browser>,
        frame: Option<Frame>,
        requesting_origin: Option<&CefString>,
        permissions: Option<Vec<Kind>>,
        cef_id: Option<u64>,
        complete: Box<dyn FnOnce(Outcome)>,
    ) {
        let (Some(browser), Some(frame), Some(origin), Some(permissions)) = (
            browser,
            frame,
            requesting_origin.and_then(|raw| origin(&raw.to_string(), true)),
            permissions,
        ) else {
            complete(Outcome::Deny);
            return;
        };
        let context_matches = browser
            .host()
            .and_then(|host| host.request_context())
            .is_some_and(|context| {
                context.is_same(Some(&mut self.context.clone())) != 0
                    && (!self.state.private
                        || (context.is_global() == 0
                            && CefString::from(&context.cache_path())
                                .to_string()
                                .is_empty()))
            });
        let id = frame_id(&frame);
        if !context_matches || id.is_empty() || !matches_frame(browser, &frame, &origin) {
            complete(Outcome::Deny);
            return;
        }
        let browser = browser.clone();
        let expected = origin.clone();
        let page_url = CefString::from(&frame.url()).to_string();
        let identifier = CefString::from(id.as_str());
        self.state.submit(
            browser.identifier(),
            id,
            origin,
            permissions,
            cef_id,
            Box::new(move || {
                browser.is_valid() != 0
                    && (cef_id.is_none() || prompt_frame(&browser, &expected)
                        .is_some_and(|frame| frame_id(&frame) == identifier.to_string()))
                    && browser
                        .frame_by_identifier(Some(&identifier))
                        .is_some_and(|current| {
                            matches_frame(&browser, &current, &expected)
                                && CefString::from(&current.url()).to_string() == page_url
                        })
            }),
            complete,
        );
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn origins_and_masks_fail_closed() {
        assert_eq!(
            origin("https://EXAMPLE.test:443/", true).as_deref(),
            Some("https://example.test")
        );
        for bad in [
            "file:///tmp",
            "http://example.test",
            "https://user@example.test",
            "https://@example.test",
            "https://example.test/path",
            "https://example.test/path/..",
            "https://example.test/?x",
            "https://example.test\\@evil.test",
        ] {
            assert_eq!(origin(bad, true), None, "{bad}");
        }
        assert!(origin("http://[::1]:8080", true).is_some());
        assert!(kinds(0, MEDIA).is_none());
        assert!(
            kinds(
                MediaAccessPermissionTypes::DEVICE_AUDIO_CAPTURE.mask() | (1 << 31),
                MEDIA
            )
            .is_none()
        );
        assert!(
            kinds(
                MediaAccessPermissionTypes::DESKTOP_VIDEO_CAPTURE.mask(),
                MEDIA
            )
            .is_none()
        );
    }

    fn submit(state: &State, live: bool) -> Rc<Cell<Option<Outcome>>> {
        let result = Rc::new(Cell::new(None));
        let log = result.clone();
        state.submit(
            1,
            "frame".into(),
            "https://example.test".into(),
            vec![Kind::Camera],
            None,
            Box::new(move || live),
            Box::new(move |result| log.set(Some(result))),
        );
        result
    }

    fn response(state: &State) -> Answer {
        let prompt = &state.poll()[0];
        serde_json::from_value(serde_json::json!({
            "id": prompt.id, "browser": prompt.browser, "frame": prompt.frame,
            "origin": prompt.origin, "decision": "allow", "remember": true
        }))
        .unwrap()
    }

    #[test]
    fn only_matching_live_answer_can_be_remembered() {
        let state = State::new(false);
        let stale = submit(&state, false);
        assert!(!state.answer(response(&state), 1));
        assert_eq!(stale.get(), Some(Outcome::Cancel));

        let pending = submit(&state, true);
        let mut wrong = response(&state);
        wrong.frame = "other".into();
        assert!(!state.answer(wrong, 1));
        let mut wrong = response(&state);
        wrong.origin = "https://other.test".into();
        assert!(!state.answer(wrong, 1));
        assert!(!state.answer(response(&state), 2));
        let answer = response(&state);
        let repeat = response(&state);
        assert!(state.answer(answer, 1));
        assert!(!state.answer(repeat, 1));
        assert_eq!(pending.get(), Some(Outcome::Allow));
        assert_eq!(submit(&state, true).get(), Some(Outcome::Allow));
    }

    #[test]
    fn remembered_decisions_survive_restart_and_revocation() {
        let directory = tempfile::tempdir().unwrap();
        let state = State::new(false);
        state.remembered.replace(rules(directory.path()).unwrap());
        let pending = submit(&state, true);
        assert!(state.answer(response(&state), 1));
        assert_eq!(pending.get(), Some(Outcome::Allow));
        let reopened = State::new(false);
        reopened
            .remembered
            .replace(rules(directory.path()).unwrap());
        assert_eq!(submit(&reopened, true).get(), Some(Outcome::Allow));
        reopened.revoke("https://example.test").unwrap();
        assert!(rules(directory.path()).unwrap().items.is_empty());
        assert_eq!(submit(&reopened, true).get(), None);
    }

    #[test]
    fn navigation_and_browser_close_cancel_pending_requests() {
        let state = State::new(false);
        let frame = submit(&state, true);
        let stale = response(&state);
        state.cancel_frame(1, "other");
        assert_eq!(frame.get(), None);
        state.cancel_frame(1, "frame");
        assert_eq!(frame.get(), Some(Outcome::Cancel));
        assert!(!state.answer(stale, 1));
        let browser = submit(&state, true);
        state.cancel_browser(1);
        assert_eq!(browser.get(), Some(Outcome::Cancel));
        assert!(state.poll().is_empty());
    }

    #[test]
    fn explicit_deny_is_scoped_to_the_normal_context() {
        let state = State::new(false);
        let pending = submit(&state, true);
        let mut answer = response(&state);
        answer.decision = Decision::Deny;
        assert!(state.answer(answer, 1));
        assert_eq!(pending.get(), Some(Outcome::Deny));
        assert_eq!(submit(&state, true).get(), Some(Outcome::Deny));
        let other = State::new(false);
        assert_eq!(submit(&other, true).get(), None);
    }

    #[test]
    fn private_never_remembers_and_shutdown_drains_queue() {
        let state = State::new(true);
        let first = submit(&state, true);
        assert!(state.answer(response(&state), 1));
        assert_eq!(first.get(), Some(Outcome::Allow));
        let queued: Vec<_> = (0..MAX_PENDING).map(|_| submit(&state, true)).collect();
        assert_eq!(state.poll().len(), MAX_PENDING);
        assert_eq!(submit(&state, true).get(), Some(Outcome::Deny));
        state.shutdown();
        assert!(state.poll().is_empty());
        assert!(
            queued
                .iter()
                .all(|result| result.get() == Some(Outcome::Cancel))
        );
        assert_eq!(submit(&state, true).get(), Some(Outcome::Deny));
    }
}
