//! Both CEF clients resolve physical keydown through this table on the UI thread.
use cef::{KeyEvent, KeyEventType, sys::cef_event_flags_t as Flags};
use std::{cell::RefCell, collections::BTreeMap, io, path::Path};

pub(super) const DEFAULT: &str = include_str!("../../../../defaults/keys.json");
pub(super) const ACTIONS: &[&str] = &[
    "new-tab",
    "palette-new-tab",
    "palette-address",
    "focus-address",
    "close-tab",
    "bookmark-page",
    "manage-plugins",
    "install-plugin",
    "import-data",
    "ask-agent",
    "settings",
    "welcome",
    "bookmarks-page",
    "history-page",
    "downloads-page",
    "passwords",
    "notes",
    "archived-tabs",
    "boosts",
    "new-terminal",
    "pin-tab",
    "split-screen",
    "exit-split",
    "find-in-page",
    "next-space",
    "new-private-space",
    "next-tab",
    "previous-tab",
    "zoom-in",
    "zoom-out",
    "zoom-reset",
    "print-page",
    "reopen-tab",
    "reload",
    "back",
    "forward",
    "toggle-sidebar",
    "inspect-interface",
];
const CTRL: u32 = Flags::EVENTFLAG_CONTROL_DOWN.0 as u32;
const ALT: u32 = Flags::EVENTFLAG_ALT_DOWN.0 as u32;
const SHIFT: u32 = Flags::EVENTFLAG_SHIFT_DOWN.0 as u32;
const CMD: u32 = Flags::EVENTFLAG_COMMAND_DOWN.0 as u32;
const PRIMARY: u32 = if cfg!(target_os = "macos") { CMD } else { CTRL };
const RECOVER: (u32, i32) = (CTRL | ALT | SHIFT, 27);
type Table = BTreeMap<(u32, i32), &'static str>;

fn chord(text: &str) -> Option<(u32, i32)> {
    let lower = text.to_ascii_lowercase();
    let (mods, key) = lower.rsplit_once('+')?;
    let mut flags = 0;
    for m in mods.split('+') {
        let bit = match m {
            "commandorcontrol" | "cmdorctrl" => PRIMARY,
            "ctrl" | "control" => CTRL,
            "alt" => ALT,
            "shift" => SHIFT,
            "cmd" | "command" | "super" => CMD,
            _ => return None,
        };
        if flags & bit != 0 {
            return None;
        }
        flags |= bit;
    }
    let code = match key {
        "plus" => {
            flags |= SHIFT;
            187
        }
        "=" => 187,
        "-" => 189,
        "[" => 219,
        "]" => 221,
        ";" => 186,
        "'" => 222,
        "," => 188,
        "." => 190,
        "/" => 191,
        "`" => 192,
        "left" => 37,
        "up" => 38,
        "right" => 39,
        "down" => 40,
        "tab" => 9,
        "enter" | "return" => 13,
        "escape" | "esc" => 27,
        "space" => 32,
        "backspace" => 8,
        "delete" => 46,
        "insert" => 45,
        "home" => 36,
        "end" => 35,
        "pageup" => 33,
        "pagedown" => 34,
        "numadd" => 107,
        "numsub" => 109,
        k if k.len() == 1 && k.as_bytes()[0].is_ascii_alphanumeric() => {
            k.as_bytes()[0].to_ascii_uppercase() as i32
        }
        k if k.len() == 4 && k.starts_with("num") && k.as_bytes()[3].is_ascii_digit() => {
            96 + (k.as_bytes()[3] - b'0') as i32
        }
        k if k.starts_with('f') => {
            111 + k[1..]
                .parse::<i32>()
                .ok()
                .filter(|n| (1..=24).contains(n))?
        }
        _ => return None,
    };
    Some((flags, code))
}

fn parse(text: &str) -> io::Result<Table> {
    let entries: BTreeMap<String, String> = serde_json::from_str(text)?;
    let mut table = Table::new();
    for (key, id) in entries {
        let key = chord(&key).ok_or_else(|| io::Error::other("Invalid accelerator"))?;
        let action = ACTIONS
            .iter()
            .copied()
            .find(|s| *s == id)
            .ok_or_else(|| io::Error::other("Unknown shortcut action"))?;
        if key == RECOVER || table.insert(key, action).is_some() {
            return Err(io::Error::other("Reserved or duplicate accelerator"));
        }
    }
    Ok(table)
}
pub(super) fn validate(text: &str) -> io::Result<()> {
    if text.len() > 32768 {
        return Err(io::Error::other("Shortcut file too large"));
    }
    parse(text).map(|_| ())
}
thread_local! { static CURRENT:RefCell<Table> = RefCell::new(parse(DEFAULT).expect("bundled key map")); }
pub(super) fn refresh(root: &Path, factory: bool) -> io::Result<()> {
    let text = if factory {
        DEFAULT.to_owned()
    } else {
        super::read_config(root, "keys.json", 32 * 1024)?
    };
    let keys = parse(&text)?;
    CURRENT.with(|slot| slot.replace(keys));
    Ok(())
}
pub(crate) fn action(event: &KeyEvent) -> Option<&'static str> {
    if !matches!(
        event.type_,
        KeyEventType::RAWKEYDOWN | KeyEventType::KEYDOWN
    ) || event.modifiers & Flags::EVENTFLAG_ALTGR_DOWN.0 as u32 != 0
    {
        return None;
    }
    let mut code = event.windows_key_code;
    if event.modifiers & Flags::EVENTFLAG_IS_KEY_PAD.0 as u32 != 0 {
        code = match code {
            48..=57 => code + 48,
            187 => 107,
            189 => 109,
            other => other,
        };
    }
    let key = (event.modifiers & (CTRL | ALT | SHIFT | CMD), code);
    if key == RECOVER {
        return Some("recover-interface");
    }
    CURRENT.with_borrow(|table| table.get(&key).copied())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn one_table_for_shell_and_page_keeps_last_valid_and_reserves_recovery() {
        let root = tempfile::tempdir().unwrap();
        let dir = super::super::config(root.path()).unwrap();
        let keys = dir.join("keys.json");
        let mut e = KeyEvent {
            type_: KeyEventType::RAWKEYDOWN,
            modifiers: PRIMARY,
            windows_key_code: 76,
            ..Default::default()
        };
        refresh(root.path(), true).unwrap();
        assert_eq!(action(&e), Some("palette-address"));
        std::fs::write(&keys, r#"{"CmdOrCtrl+K":"palette-address"}"#).unwrap();
        refresh(root.path(), false).unwrap();
        assert_eq!(action(&e), None);
        e.windows_key_code = 75;
        for invalid in [
            r#"{"Shift+Alt+Ctrl+Esc":"settings"}"#,
            r#"{"CmdOrCtrl+K":"shell-exec"}"#,
            "{",
        ] {
            std::fs::write(&keys, invalid).unwrap();
            assert!(refresh(root.path(), false).is_err());
            assert_eq!(action(&e), Some("palette-address"));
        }
        e.type_ = KeyEventType::KEYUP;
        assert_eq!(action(&e), None);
        e.type_ = KeyEventType::KEYDOWN;
        e.windows_key_code = 27;
        e.modifiers = CTRL | ALT | SHIFT;
        assert_eq!(action(&e), Some("recover-interface"));
        assert_eq!(
            parse(DEFAULT).unwrap().get(&(PRIMARY, 107)),
            Some(&"zoom-in")
        );
        refresh(root.path(), true).unwrap();
    }
}
