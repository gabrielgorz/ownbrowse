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

fn tr(key: &'static str) -> &'static str {
    static PT: LazyLock<HashMap<String, String>> = LazyLock::new(||
        serde_json::from_str(include_str!("../../../../locales/pt-BR.json")).expect("bundled language catalog"));
    if super::portuguese() { PT.get(key).map_or(key, String::as_str) } else { key }
}

fn link(params: &ContextMenuParams) -> Option<String> {
    web_url(&CefString::from(&params.link_url()).to_string())
}

fn image(params: &ContextMenuParams) -> Option<String> {
    (params.media_type() == ContextMenuMediaType::IMAGE)
        .then(|| web_url(&CefString::from(&params.source_url()).to_string())).flatten()
}

fn selection(params: &ContextMenuParams) -> String {
    CefString::from(&params.selection_text()).to_string().trim().chars().take(200).collect()
}

fn add(model: &MenuModel, id: i32, label: &str, enabled: bool) {
    model.add_item(id, Some(&label.into()));
    if !enabled { model.set_enabled(id, 0); }
}

fn separator(model: &MenuModel) {
    if model.count() != 0 { model.add_separator(); }
}

// CEF uses the native clipboard for Views text fields on all three platforms.
fn copy_address(browser: &mut Browser, address: &str) {
    let Some(window) = browser_view_get_for_browser(Some(browser)).and_then(|v| v.window()) else { return };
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
            if link(p).is_some() {
                add(model, OPEN_LINK, tr("Open link in a new tab"), true);
                add(model, COPY_LINK, tr("Copy link address"), true);
            }
            if image(p).is_some() {
                separator(model);
                add(model, OPEN_IMAGE, tr("Open image in a new tab"), true);
                add(model, COPY_IMAGE, tr("Copy image address"), true);
                add(model, SAVE_IMAGE, tr("Save image as…"), true);
            }
            if p.is_editable() != 0 {
                separator(model);
                let mut words = CefStringList::new();
                if p.is_spell_check_enabled() != 0 && p.dictionary_suggestions(Some(&mut words)) != 0 {
                    let mut count = 0;
                    for (i, word) in words.into_iter().take(5).enumerate() {
                        add(model, MenuId::SPELLCHECK_SUGGESTION_0.get_raw() as i32 + i as i32, &word, true);
                        count += 1;
                    }
                    if count > 0 { separator(model); }
                }
                use cef::sys::cef_context_menu_edit_state_flags_t as Flags;
                let flags = *p.edit_state_flags().as_ref();
                for (id, label, flag) in [
                    (MenuId::CUT, "Cut", Flags::CM_EDITFLAG_CAN_CUT),
                    (MenuId::COPY, "Copy", Flags::CM_EDITFLAG_CAN_COPY),
                    (MenuId::PASTE, "Paste", Flags::CM_EDITFLAG_CAN_PASTE),
                    (MenuId::SELECT_ALL, "Select all", Flags::CM_EDITFLAG_CAN_SELECT_ALL),
                ] { add(model, id.get_raw() as i32, tr(label), flags.0 & flag.0 != 0); }
            } else {
                let selected = selection(p);
                if !selected.is_empty() {
                    separator(model);
                    add(model, MenuId::COPY.get_raw() as i32, tr("Copy"), true);
                    let mut excerpt: String = selected.chars().take(30).collect();
                    if excerpt.len() < selected.len() { excerpt.pop(); excerpt.push('…'); }
                    add(model, SEARCH, &tr("Search the web for \"{0}\"").replace("{0}", &excerpt), true);
                } else if model.count() == 0 {
                    add(model, MenuId::BACK.get_raw() as i32, tr("Back"), browser.can_go_back() != 0);
                    add(model, MenuId::FORWARD.get_raw() as i32, tr("Forward"), browser.can_go_forward() != 0);
                    add(model, MenuId::RELOAD.get_raw() as i32, tr("Reload"), true);
                    separator(model);
                    add(model, MenuId::PRINT.get_raw() as i32, tr("Print…"), true);
                }
            }
            separator(model);
            add(model, INSPECT, tr("Inspect element"), true);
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
                    if let Some(url) = url { host::menu_open_tab(browser, url); }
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
