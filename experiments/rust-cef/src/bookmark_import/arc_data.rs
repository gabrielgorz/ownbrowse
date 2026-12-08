use super::ImportError;
use crate::spaces::{NormalSpace, Pin, Tab};
use serde_json::{Value, json};

pub(super) fn label(raw: &str, limit: usize) -> String {
    let mut units = 0;
    raw.trim()
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= limit
        })
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .to_owned()
}
#[derive(Debug, Default, Clone)]
pub(crate) struct ArcData {
    pub spaces: Vec<NormalSpace>,
    pub preferences: serde_json::Map<String, Value>,
    pub ignored: usize,
}
impl ArcData {
    pub(super) fn parse(root: &Value) -> Result<Self, ImportError> {
        let mut arc = Self::default();
        let spaces = root["spaces"].as_array().ok_or(ImportError::Format)?;
        if spaces.len() > 20 {
            return Err(ImportError::TooLarge);
        }
        let mut loose = 0;
        for s in spaces {
            let name = label(s["name"].as_str().ok_or(ImportError::Format)?, 40);
            if name.is_empty() {
                return Err(ImportError::Format);
            }
            let mut space = crate::spaces::empty(0, &name);
            for tab in s["tabs"].as_array().ok_or(ImportError::Format)? {
                let url = tab["url"]
                    .as_str()
                    .filter(|s| s.len() <= 2000)
                    .and_then(crate::policy::web_url);
                let Some(url) = url else {
                    arc.ignored += 1;
                    continue;
                };
                let title = label(tab["title"].as_str().unwrap_or(""), 200);
                match tab.get("pinned") {
                    Some(Value::Bool(true)) => space.pinned_tabs.push(Pin { url, title }),
                    None | Some(Value::Bool(false)) => {
                        loose += 1;
                        space.tabs.push(Tab {
                            url,
                            title,
                            active: false,
                        })
                    }
                    _ => arc.ignored += 1,
                }
                if space.pinned_tabs.len() > 100 || loose > 200 {
                    return Err(ImportError::TooLarge);
                }
            }
            arc.spaces.push(space);
        }
        if let Some(prefs) = root.get("preferences") {
            for (key, value) in prefs.as_object().ok_or(ImportError::Format)? {
                if (key == "spellcheck" && value.is_boolean())
                    || (key == "theme"
                        && matches!(value.as_str(), Some("dark" | "light" | "system")))
                {
                    arc.preferences.insert(key.clone(), value.clone());
                } else {
                    arc.ignored += 1
                }
            }
        }
        Ok(arc)
    }
    pub(crate) fn review(&self) -> Value {
        json!({"spaces":self.spaces.iter().map(|s|json!({"name":s.name,"tabs":s.pinned_tabs.iter().map(|p|(&p.title,&p.url,true)).chain(s.tabs.iter().map(|t|(&t.title,&t.url,false))).map(|(title,url,pinned)|json!({"sample":display(title,url),"pinned":pinned})).collect::<Vec<_>>()})).collect::<Vec<_>>(),"preferences":self.preferences,"ignored":self.ignored})
    }
}
pub(super) fn display(title: &str, url: &str) -> (String, String) {
    let host = url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .unwrap_or_default();
    (
        if title.contains("://") {
            String::new()
        } else {
            title.to_owned()
        },
        host,
    )
}
