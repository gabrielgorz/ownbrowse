use super::{History, MAX_VISITS, Visit};
use std::{collections::HashMap, io};

impl History {
    pub(crate) fn import_visits(&mut self, imported: &[Visit]) -> io::Result<()> {
        let mut merged = self.visits.clone();
        let mut known: HashMap<String, usize> = merged
            .iter()
            .enumerate()
            .map(|(i, v)| (v.url.clone(), i))
            .collect();
        for visit in imported {
            if let Some(&i) = known.get(&visit.url) {
                if visit.t > merged[i].t {
                    merged[i].t = visit.t;
                    if merged[i].title.is_empty() {
                        merged[i].title.clone_from(&visit.title)
                    }
                }
            } else {
                known.insert(visit.url.clone(), merged.len());
                merged.push(visit.clone());
            }
        }
        merged.sort_by_key(|v| v.t);
        merged.drain(..merged.len().saturating_sub(MAX_VISITS));
        self.replace(merged)
    }
}
