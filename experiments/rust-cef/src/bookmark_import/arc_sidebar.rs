use super::{ImportError, Preview};
use serde_json::Value;
use std::collections::HashMap;

struct Items<'a> {
    nodes: Vec<&'a Value>,
    by_id: HashMap<&'a str, usize>,
    seen: Vec<bool>,
}

impl<'a> Items<'a> {
    fn read(raw: &'a [Value]) -> Result<Self, ImportError> {
        let mut nodes = Vec::new();
        let mut by_id = HashMap::new();
        let mut key = None;
        for value in raw {
            if let Some(id) = value.as_str() {
                key = Some(id);
            } else if value.is_object() {
                if let Some(id) = value["id"].as_str().or(key.take())
                    && by_id.insert(id, nodes.len()).is_some()
                {
                    return Err(ImportError::Format);
                }
                nodes.push(value);
            }
        }
        let seen = vec![false; nodes.len()];
        Ok(Self { nodes, by_id, seen })
    }

    fn children(&self, index: usize) -> impl Iterator<Item = usize> + '_ {
        self.nodes[index]["childrenIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|id| self.by_id.get(id.as_str()?).copied())
    }

    fn visit(
        &mut self,
        index: usize,
        parent: usize,
        depth: usize,
        out: &mut Preview,
    ) -> Result<(), ImportError> {
        if std::mem::replace(&mut self.seen[index], true) {
            return Ok(());
        }
        // Empty containers and split views can link many nodes without adding a folder.
        if depth > 32 {
            return Err(ImportError::TooLarge);
        }
        let item = self.nodes[index];
        let title = item["title"].as_str().unwrap_or("");
        let data = &item["data"];
        let parent = if data["list"].is_object() {
            out.folder(parent, title)?
        } else {
            parent
        };
        let tab = &data["tab"];
        if let Some(url) = tab["savedURL"].as_str() {
            let title = if title.trim().is_empty() {
                tab["savedTitle"].as_str().unwrap_or("")
            } else {
                title
            };
            out.link(parent, url, title)?;
        }
        for id in item["childrenIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if let Some(&child) = self.by_id.get(id) {
                self.visit(child, parent, depth + 1, out)?;
            }
        }
        Ok(())
    }

    fn section(
        &mut self,
        title: &str,
        pairs: &Value,
        root: usize,
        out: &mut Preview,
    ) -> Result<(), ImportError> {
        let mut folder = None;
        for pair in pairs.as_array().into_iter().flat_map(|a| a.chunks_exact(2)) {
            if let Some(&index) = pair[1].as_str().and_then(|id| self.by_id.get(id))
                && !self.seen[index]
            {
                let parent = match folder {
                    Some(id) => id,
                    None => *folder.insert(out.folder(root, title)?),
                };
                self.visit(index, parent, 0, out)?;
            }
        }
        Ok(())
    }
}

pub(super) fn convert(containers: &[Value], out: &mut Preview) -> Result<(), ImportError> {
    let mut arc = None;
    for container in containers {
        let Some(raw) = container["items"].as_array() else {
            continue;
        };
        let mut items = Items::read(raw)?;
        if !items.nodes.iter().any(|node| {
            node["data"]["tab"]["savedURL"].is_string() || node["data"]["list"].is_object()
        }) {
            continue;
        }
        let root = match arc {
            Some(id) => id,
            None => *arc.insert(out.folder(0, "Arc")?),
        };
        items.section("Favorites", &container["topAppsContainerIDs"], root, out)?;
        for space in container["spaces"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|s| s.is_object())
        {
            let pairs = space
                .get("newContainerIDs")
                .unwrap_or(&space["containerIDs"]);
            items.section(space["title"].as_str().unwrap_or(""), pairs, root, out)?;
        }
        // Older sidebars may only name children, or contain a flat array of saved tabs.
        let mut child = vec![false; items.nodes.len()];
        for i in 0..items.nodes.len() {
            for index in items.children(i) {
                child[index] = true;
            }
        }
        for (i, has_parent) in child.into_iter().enumerate() {
            if !has_parent {
                items.visit(i, root, 0, out)?;
            }
        }
        for i in 0..items.nodes.len() {
            items.visit(i, root, 0, out)?;
        }
    }
    Ok(())
}
