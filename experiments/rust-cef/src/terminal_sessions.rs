// Session handles and output stay in memory and are scoped to a normal space.
use super::{Action, DATA_DIR};
use crate::terminal::{Terminal, profiles::Profiles};
use serde_json::json;
use std::cell::{Cell, RefCell};

struct Session {
    id: u64,
    space: i64,
    profile: String,
    name: String,
    terminal: Terminal,
    text: String,
    end: u64,
}

thread_local! {
    static SESSIONS: RefCell<Vec<Session>> = const { RefCell::new(Vec::new()) };
    static NEXT: Cell<u64> = const { Cell::new(1) };
}

pub(super) fn space_running(space:i64) -> bool {
    SESSIONS.with_borrow(|all| all.iter().any(|s| s.space == space && s.terminal.running()))
}

pub(super) fn close_space(space: i64) {
    SESSIONS.with_borrow_mut(|all| all.retain(|s| s.space != space));
}

pub(super) fn shutdown() {
    SESSIONS.with_borrow_mut(Vec::clear);
}

fn snapshot(space: i64, session: Option<u64>, after: Option<u64>) -> Result<String, &'static str> {
    SESSIONS.with_borrow_mut(|all| {
        let sessions: Vec<_> = all.iter().filter(|s| s.space == space)
            .map(|s| json!({"id":s.id, "name":s.name, "profile":s.profile})).collect();
        let latest = all.iter().rposition(|s| s.space == space);
        let selected = session.and_then(|id| all.iter().position(|s| s.space == space && s.id == id));
        let slot = selected.or(latest).map(|i| &mut all[i]);
        let after = after.filter(|_| selected.is_some());
        let Some(s) = slot else {
            return Ok(json!({"available":true,"running":false,"text":"","sessions":sessions}).to_string());
        };
        let packet = s.terminal.poll();
        s.end += packet.text.len() as u64;
        s.text.push_str(&packet.text);
        if s.text.len() > 65536 {
            let cut = s.text.ceil_char_boundary(s.text.len() - 65536);
            s.text.drain(..cut);
        }
        let start = s.end - s.text.len() as u64;
        let offset = after.filter(|n| *n >= start && *n <= s.end)
            .map_or(0, |n| (n - start) as usize);
        let offset = if s.text.is_char_boundary(offset) { offset } else { 0 };
        Ok(json!({"available":true, "running":packet.running, "text":&s.text[offset..],
            "session":s.id, "code":packet.code, "from":start + offset as u64, "end":s.end, "sessions":sessions}).to_string())
    })
}

pub(super) fn action(action: Action, space: i64, private: bool) -> Result<String, &'static str> {
    let trusted = std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_none()
        || std::env::var_os("OWNBROWSE_CEF_TERMINAL_SHELL").is_some();
    let Some(root) = DATA_DIR
        .with_borrow(Clone::clone)
        .filter(|_| !private && trusted)
    else {
        return match action {
            Action::TerminalState { .. } => {
                Ok(r#"{"available":false,"text":"","running":false}"#.into())
            }
            _ => Err("Terminal unavailable"),
        };
    };
    let automatic = || {
        std::env::var_os("OWNBROWSE_CEF_UI_DIR").is_none()
            && !crate::security::require_approval(&root)
    };
    let profiles = || Profiles::load(&root).map_err(|_| "Cannot verify terminal profiles");
    match action {
        Action::TerminalState { session, after } => snapshot(space, session, after),
        Action::TerminalProfiles {} => Ok(profiles()?.list(automatic()).to_string()),
        Action::TerminalApprove {
            profile,
            space: expected,
        } if expected == space => {
            let mut store = profiles()?;
            store
                .update(&root, &profile, true)
                .map_err(|_| "Cannot approve terminal profile")?;
            Ok(store.list(automatic()).to_string())
        }
        Action::TerminalRevoke {
            profile,
            space: expected,
        } if expected == space => {
            let mut store = profiles()?;
            store
                .update(&root, &profile, false)
                .map_err(|_| "Cannot revoke terminal profile")?;
            SESSIONS.with_borrow_mut(|all| all.retain(|s| s.profile != profile));
            Ok(store.list(automatic()).to_string())
        }
        Action::TerminalOpen {
            profile,
            space: expected,
        } if expected == space => {
            let mut store = profiles()?;
            let p = store
                .for_open(&root, &profile, automatic())
                .map_err(|_| "Review and approve this terminal profile first")?;
            let id = SESSIONS.with_borrow_mut(|all| {
                if all.len() >= 8 {
                    return Err("Terminal limit reached");
                }
                let terminal = Terminal::open(p).map_err(|_| "Cannot start terminal")?;
                let id = NEXT.get();
                NEXT.set(id.checked_add(1).ok_or("Terminal limit reached")?);
                let name = if p.name.is_empty() {
                    p.command
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned()
                } else {
                    p.name.clone()
                };
                all.push(Session {
                    id,
                    space,
                    profile,
                    name,
                    terminal,
                    text: String::new(),
                    end: 0,
                });
                Ok(id)
            })?;
            snapshot(space, Some(id), None)
        }
        Action::TerminalClose { session } => {
            SESSIONS.with_borrow_mut(|all| all.retain(|s| s.space != space || s.id != session));
            snapshot(space, None, None)
        }
        Action::TerminalWrite { session, .. } | Action::TerminalResize { session, .. } => {
            SESSIONS.with_borrow(|all| {
                let s = all
                    .iter()
                    .find(|s| s.space == space && s.id == session && s.terminal.running())
                    .ok_or("Terminal is closed")?;
                match action {
                    Action::TerminalWrite { text, .. } => s.terminal.write(&text),
                    Action::TerminalResize { cols, rows, .. } => s.terminal.resize(cols, rows),
                    _ => unreachable!(),
                }
                .map_err(|_| "Cannot send to terminal")
            })?;
            Ok("true".into())
        }
        _ => Err("Terminal unavailable"),
    }
}
