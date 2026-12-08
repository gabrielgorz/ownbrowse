use crate::{host, policy::web_url};
use cef::*;
use std::{collections::HashMap, sync::LazyLock};

const OPEN_LINK: i32 = 26500; // MENU_ID_USER_FIRST
const COPY_LINK: i32 = 26501;
const OPEN_IMAGE: i32 = 26502;
const COPY_IMAGE: i32 = 26503;
const SAVE_IMAGE: i32 = 26504;
const SEARCH: i32 = 26505;
const INSPECT: i32 = 26506;

fn tr(key: &'static str, portuguese: bool) -> &'static str {
    static PT: LazyLock<HashMap<String, String>> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../../../../locales/pt-BR.json"))
            .expect("bundled language catalog")
    });
    if portuguese {
        PT.get(key).map_or(key, String::as_str)
    } else {
        key
    }
}

fn link(params: &ContextMenuParams) -> Option<String> {
    web_url(&CefString::from(&params.link_url()).to_string())
}

fn image(params: &ContextMenuParams) -> Option<String> {
    (params.media_type() == ContextMenuMediaType::IMAGE)
        .then(|| web_url(&CefString::from(&params.source_url()).to_string()))
        .flatten()
}

fn selection(params: &ContextMenuParams) -> String {
    CefString::from(&params.selection_text())
        .to_string()
        .trim()
        .chars()
        .take(200)
        .collect()
}

#[derive(Default)]
struct Context {
    link: bool,
    image: bool,
    editable: bool,
    edit_flags: ContextMenuEditStateFlags,
    selection: String,
    suggestions: Vec<String>,
    back: bool,
    forward: bool,
}

#[derive(Debug)]
struct Item {
    id: i32,
    label: String,
    enabled: bool,
}

fn add(items: &mut Vec<Option<Item>>, id: i32, label: &str, enabled: bool) {
    items.push(Some(Item {
        id,
        label: label.into(),
        enabled,
    }));
}

fn separator(items: &mut Vec<Option<Item>>) {
    if !items.is_empty() {
        items.push(None);
    }
}

fn menu(p: Context, portuguese: bool) -> Vec<Option<Item>> {
    let mut items = Vec::new();
    let tr = |key| tr(key, portuguese);
    if p.link {
        add(&mut items, OPEN_LINK, tr("Open link in a new tab"), true);
        add(&mut items, COPY_LINK, tr("Copy link address"), true);
    }
    if p.image {
        separator(&mut items);
        add(&mut items, OPEN_IMAGE, tr("Open image in a new tab"), true);
        add(&mut items, COPY_IMAGE, tr("Copy image address"), true);
        add(&mut items, SAVE_IMAGE, tr("Save image as…"), true);
    }
    if p.editable {
        separator(&mut items);
        for (i, word) in p.suggestions.iter().take(5).enumerate() {
            add(
                &mut items,
                MenuId::SPELLCHECK_SUGGESTION_0.get_raw() as i32 + i as i32,
                word,
                true,
            );
        }
        if !p.suggestions.is_empty() {
            separator(&mut items);
        }
        use cef::sys::cef_context_menu_edit_state_flags_t as Flags;
        let flags = p.edit_flags.as_ref();
        for (id, label, flag) in [
            (MenuId::CUT, "Cut", Flags::CM_EDITFLAG_CAN_CUT),
            (MenuId::COPY, "Copy", Flags::CM_EDITFLAG_CAN_COPY),
            (MenuId::PASTE, "Paste", Flags::CM_EDITFLAG_CAN_PASTE),
            (
                MenuId::SELECT_ALL,
                "Select all",
                Flags::CM_EDITFLAG_CAN_SELECT_ALL,
            ),
        ] {
            add(
                &mut items,
                id.get_raw() as i32,
                tr(label),
                flags.0 & flag.0 != 0,
            );
        }
    } else {
        let selected = p.selection.trim();
        if !selected.is_empty() {
            separator(&mut items);
            add(&mut items, MenuId::COPY.get_raw() as i32, tr("Copy"), true);
            let mut excerpt: String = selected.chars().take(30).collect();
            if excerpt.len() < selected.len() {
                excerpt.pop();
                excerpt.push('…');
            }
            add(
                &mut items,
                SEARCH,
                &tr("Search the web for \"{0}\"").replace("{0}", &excerpt),
                true,
            );
        } else if items.is_empty() {
            add(
                &mut items,
                MenuId::BACK.get_raw() as i32,
                tr("Back"),
                p.back,
            );
            add(
                &mut items,
                MenuId::FORWARD.get_raw() as i32,
                tr("Forward"),
                p.forward,
            );
            add(
                &mut items,
                MenuId::RELOAD.get_raw() as i32,
                tr("Reload"),
                true,
            );
            separator(&mut items);
            add(
                &mut items,
                MenuId::PRINT.get_raw() as i32,
                tr("Print…"),
                true,
            );
        }
    }
    separator(&mut items);
    add(&mut items, INSPECT, tr("Inspect element"), true);
    items
}

// CEF uses the native clipboard for Views text fields on all three platforms.
fn copy_address(browser: &mut Browser, address: &str) {
    let Some(window) = browser_view_get_for_browser(Some(browser)).and_then(|v| v.window()) else {
        return;
    };
    if let Some(field) = textfield_create(None) {
        let mut view = View::from(&field);
        view.set_visible(0);
        window.add_child_view(Some(&mut view));
        field.set_text(Some(&address.into()));
        field.select_all(0);
        field.execute_command(TextFieldCommands::COPY);
        window.remove_child_view(Some(&mut view));
    }
}

wrap_client! { struct Inspector {} impl Client {} }

wrap_context_menu_handler! {
    pub(crate) struct PageMenu {}
    impl ContextMenuHandler {
        fn on_before_context_menu(&self, browser: Option<&mut Browser>, _frame: Option<&mut Frame>, params: Option<&mut ContextMenuParams>, model: Option<&mut MenuModel>) {
            let (Some(browser), Some(p), Some(model)) = (browser, params, model) else { return };
            model.clear();
            let mut words = CefStringList::new();
            let suggestions = if p.is_editable() != 0 && p.is_spell_check_enabled() != 0 && p.dictionary_suggestions(Some(&mut words)) != 0 {
                words.into_iter().take(5).collect()
            } else { Vec::new() };
            let context = Context {
                link: link(p).is_some(), image: image(p).is_some(), editable: p.is_editable() != 0,
                edit_flags: p.edit_state_flags(), selection: selection(p), suggestions,
                back: browser.can_go_back() != 0, forward: browser.can_go_forward() != 0,
            };
            let request_context = browser.host().and_then(|host| host.request_context());
            for item in menu(context, super::portuguese(request_context.as_ref())) {
                if let Some(item) = item {
                    model.add_item(item.id, Some(&item.label.as_str().into()));
                    if !item.enabled { model.set_enabled(item.id, 0); }
                } else { model.add_separator(); }
            }
        }

        fn on_context_menu_command(&self, browser: Option<&mut Browser>, _frame: Option<&mut Frame>, params: Option<&mut ContextMenuParams>, id: i32, _flags: EventFlags) -> i32 {
            let (Some(browser), Some(p)) = (browser, params) else { return 1 };
            match id {
                OPEN_LINK | OPEN_IMAGE | SEARCH => {
                    let url = match id {
                        OPEN_LINK => link(p),
                        OPEN_IMAGE => image(p),
                        _ => host::PREFERENCES.with_borrow(|prefs| prefs.search_url(&selection(p))),
                    };
                    if let Some(url) = url {
                        host::queue_site_popup(Some(browser), Some(&url.as_str().into()), WindowOpenDisposition::NEW_FOREGROUND_TAB);
                    }
                }
                COPY_LINK | COPY_IMAGE => {
                    if let Some(url) = if id == COPY_LINK { link(p) } else { image(p) } { copy_address(browser, &url); }
                }
                SAVE_IMAGE => {
                    if let (Some(host), Some(url)) = (browser.host(), image(p)) { host.start_download(Some(&url.as_str().into())); }
                }
                INSPECT => {
                    if let Some(host) = browser.host() {
                        host.show_dev_tools(None, Some(&mut Inspector::new()), Some(&BrowserSettings::default()),
                            Some(&Point { x: p.xcoord(), y: p.ycoord() }));
                    }
                }
                _ => return 0, // CEF handles edit, spelling, navigation and print in the originating frame.
            }
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_menu_matches_the_clicked_target() {
        let rows = |p| menu(p, false).into_iter().flatten().collect::<Vec<_>>();
        let page = rows(Context {
            back: true,
            ..Default::default()
        });
        assert_eq!(
            page.iter()
                .map(|item| item.label.as_str())
                .collect::<Vec<_>>(),
            ["Back", "Forward", "Reload", "Print…", "Inspect element"]
        );
        assert!(page[0].enabled && !page[1].enabled);
        let page = rows(Context {
            link: true,
            image: true,
            selection: "fixture".into(),
            ..Default::default()
        });
        assert_eq!(
            page.iter().map(|item| item.id).collect::<Vec<_>>(),
            [
                OPEN_LINK,
                COPY_LINK,
                OPEN_IMAGE,
                COPY_IMAGE,
                SAVE_IMAGE,
                MenuId::COPY.get_raw() as i32,
                SEARCH,
                INSPECT
            ]
        );
        let page = rows(Context {
            editable: true,
            selection: "private draft".into(),
            suggestions: vec!["word".into(); 6],
            edit_flags: cef::sys::cef_context_menu_edit_state_flags_t::CM_EDITFLAG_CAN_PASTE.into(),
            ..Default::default()
        });
        assert_eq!(page.len(), 10);
        assert_eq!(page[4].id, MenuId::SPELLCHECK_SUGGESTION_4.get_raw() as i32);
        assert_eq!(page[5].label, "Cut");
        assert!(!page[5].enabled);
        assert_eq!(page[7].label, "Paste");
        assert!(page[7].enabled);
        assert!(!page.iter().any(|item| item.id == SEARCH));
        assert_eq!(
            menu(Context::default(), true).pop().unwrap().unwrap().label,
            "Inspecionar elemento"
        );
    }
}
