use super::{ImportError, MAX_ENTRIES};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    io,
    path::Path,
};
use url::Url;

const MAX_FOLDERS: usize = 500;
const MAX_DEPTH: usize = 8;

#[derive(Debug, Clone)]
enum Record {
    Folder(String),
    Link { url: String, title: String },
}

// A parent is the one-based index of an earlier folder. Zero is the export root.
#[derive(Debug, Default, Clone)]
pub(crate) struct Preview {
    pub(crate) legacy: Option<super::legacy::Legacy>,
    pub(crate) arc: super::arc_data::ArcData,
    pub(crate) history: Vec<crate::history::Visit>,
    pub(crate) warnings: Vec<&'static str>,
    nodes: Vec<(usize, Record)>,
    urls: HashSet<String>,
}

fn label(raw: &str, limit: usize) -> String {
    raw.trim()
        .chars()
        .take(limit)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}

impl Preview {
    pub(super) fn folder(&mut self, parent: usize, name: &str) -> Result<usize, ImportError> {
        let name = label(name, 100);
        if name.trim().is_empty() {
            return Ok(parent);
        }
        let mut ancestor = parent;
        for _ in 1..MAX_DEPTH {
            if ancestor == 0 {
                break;
            }
            ancestor = self.nodes[ancestor - 1].0;
        }
        if ancestor != 0 || self.folder_count() >= MAX_FOLDERS {
            return Err(ImportError::TooLarge);
        }
        self.nodes.push((parent, Record::Folder(name)));
        Ok(self.nodes.len())
    }

    pub(super) fn link(
        &mut self,
        parent: usize,
        url: &str,
        title: &str,
    ) -> Result<(), ImportError> {
        if url.len() > 2000 {
            return Ok(());
        }
        self.legacy_link(parent, url, title)
    }

    pub(super) fn legacy_link(
        &mut self,
        parent: usize,
        url: &str,
        title: &str,
    ) -> Result<(), ImportError> {
        if crate::policy::web_url(url).is_none() || self.urls.contains(url) {
            return Ok(());
        }
        if self.count() >= MAX_ENTRIES {
            return Err(ImportError::TooLarge);
        }
        self.urls.insert(url.to_owned());
        self.nodes.push((
            parent,
            Record::Link {
                url: url.to_owned(),
                title: label(title, 200),
            },
        ));
        Ok(())
    }

    pub(crate) fn count(&self) -> usize {
        self.urls.len()
    }

    pub(crate) fn folder_count(&self) -> usize {
        self.nodes.len() - self.count()
    }

    pub(crate) fn sample(&self) -> Vec<(String, String)> {
        self.nodes
            .iter()
            .filter_map(|(_, record)| {
                let Record::Link { url, title } = record else {
                    return None;
                };
                let host = Url::parse(url).ok()?.host_str()?.to_owned();
                // Some exporters use the full address, including its query, as the title.
                let name = if title.contains("://") {
                    String::new()
                } else {
                    title.clone()
                };
                Some((name, host))
            })
            .take(4)
            .collect()
    }

    pub(crate) fn clear_bookmarks(&mut self) {
        self.nodes.clear();
        self.urls.clear();
    }

    pub(crate) fn review(&self) -> Value {
        json!({"count":self.count(),"folderCount":self.folder_count(),"sample":self.sample(),"arc":self.arc.review(),"legacy":self.legacy.as_ref().map(|v|v.review()),
               "historyCount":self.history.len(),"historySample":self.history.iter().take(4).map(|v|super::arc_data::display(&v.title,&v.url)).collect::<Vec<_>>(),"warnings":self.warnings})
    }

    pub(crate) fn confirm(self, root: &Path) -> io::Result<Value> {
        let path = root.join("favorites-imported.json");
        let mut snapshot = match crate::favorites::load(&path) {
            Ok(value) => value,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                json!({"format":"ownbrowse-cef-favorites-v1","folders":[],"items":[]})
            }
            Err(e) => return Err(e),
        };

        let legacy = self.legacy.as_ref().and_then(|l| l.favorites.as_ref());
        if let Some(original) = legacy
            && snapshot["folders"].as_array().unwrap().is_empty()
            && snapshot["items"].as_array().unwrap().is_empty()
        {
            crate::favorites::save_local(root, original)?;
            return Ok(original.clone());
        }
        let originals: HashMap<&str, &Value> = legacy
            .into_iter()
            .flat_map(|f| f["items"].as_array().unwrap())
            .filter_map(|i| Some((i["url"].as_str()?, i)))
            .collect();
        let mut known = HashSet::new();
        let mut ids = HashSet::new();
        let mut siblings: HashMap<String, Vec<(&str, usize)>> = HashMap::new();
        for (key, parent_key) in [("folders", "parent"), ("items", "folder")] {
            for (i, record) in snapshot[key].as_array().unwrap().iter().enumerate() {
                let parent = record[parent_key].as_str().unwrap_or("");
                siblings
                    .entry(parent.to_owned())
                    .or_default()
                    .push((key, i));
                if key == "folders" {
                    ids.insert(record["id"].as_str().unwrap().to_owned());
                } else {
                    known.insert(record["url"].as_str().unwrap().to_owned());
                }
            }
        }

        // Match the shell's stable mixed order, including older records without an order.
        // Match repeated sibling folder names by occurrence, so reimport is idempotent.
        let mut matches: HashMap<(String, String), VecDeque<String>> = HashMap::new();
        for (parent, group) in &mut siblings {
            group.sort_by_key(|&(key, i)| snapshot[key][i]["order"].as_u64().unwrap_or(u64::MAX));
            for &(key, i) in group.iter().filter(|(key, _)| *key == "folders") {
                let folder = &snapshot[key][i];
                matches
                    .entry((parent.clone(), folder["name"].as_str().unwrap().into()))
                    .or_default()
                    .push_back(folder["id"].as_str().unwrap().into());
            }
        }

        let mut parents = vec![String::new(); self.nodes.len() + 1];
        let mut next_id = 1;
        let mut next_order = HashMap::new();
        for (i, (source_parent, record)) in self.nodes.into_iter().enumerate() {
            let parent = parents[source_parent].clone();
            let (key, mut value) = match record {
                Record::Folder(name) => {
                    let key = (parent.clone(), name);
                    if let Some(id) = matches.get_mut(&key).and_then(VecDeque::pop_front) {
                        parents[i + 1] = id;
                        continue;
                    }
                    if ids.len() >= MAX_FOLDERS {
                        return Err(io::Error::other("Too many folders"));
                    }
                    let id = loop {
                        let id = format!("f{next_id}");
                        next_id += 1;
                        if ids.insert(id.clone()) {
                            break id;
                        }
                    };
                    parents[i + 1] = id.clone();
                    (
                        "folders",
                        json!({"id":id,"parent":parent,"name":key.1,"imported":true}),
                    )
                }
                Record::Link { url, title } => {
                    if !known.insert(url.clone()) {
                        continue;
                    }
                    if known.len() > MAX_ENTRIES {
                        return Err(io::Error::other("Too many bookmarks"));
                    }
                    let mut item = json!({"url":url,"title":title,"t":0});
                    if let Some(original) = originals.get(url.as_str()) {
                        for field in ["t", "title", "icon", "customTitle"] {
                            if let Some(v) = original.get(field) {
                                item[field] = v.clone();
                            }
                        }
                    }
                    if !parent.is_empty() {
                        item["folder"] = json!(parent);
                    }
                    ("items", item)
                }
            };
            let order = next_order.entry(parent.clone()).or_insert_with(|| {
                let group = siblings.remove(&parent).unwrap_or_default();
                for (order, &(key, i)) in group.iter().enumerate() {
                    snapshot[key][i]["order"] = json!(order);
                }
                group.len()
            });
            value["order"] = json!(*order);
            *order += 1;
            snapshot[key].as_array_mut().unwrap().push(value);
        }

        if !next_order.is_empty() {
            crate::favorites::save_local(root, &snapshot)?;
        }
        Ok(snapshot)
    }
}
