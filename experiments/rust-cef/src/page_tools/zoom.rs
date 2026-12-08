use crate::{host::DATA_DIR, policy::web_url};
use cef::{Browser, CefString, ImplBrowser, ImplBrowserHost, ImplFrame};
use serde::{
    Deserialize, Serialize, Serializer,
    de::{MapAccess, Visitor},
};
use std::{
    cell::RefCell,
    fmt, fs,
    io::{self, Read},
    path::Path,
};

const STEPS: [f64; 17] = [
    0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
];
const MAX: usize = 500;

fn step(current: f64, direction: i32) -> Result<f64, &'static str> {
    match direction {
        -1 => Ok(STEPS
            .into_iter()
            .rev()
            .find(|f| *f < current - 1e-6)
            .unwrap_or(0.25)),
        0 => Ok(1.0),
        1 => Ok(STEPS
            .into_iter()
            .find(|f| *f > current + 1e-6)
            .unwrap_or(5.0)),
        _ => Err("Invalid page zoom step"),
    }
}

fn origin(url: &str) -> Option<String> {
    url::Url::parse(&web_url(url)?)
        .ok()
        .map(|url| url.origin().ascii_serialization())
}

#[derive(Default)]
struct Origins(Vec<(String, f64)>);

impl Origins {
    fn set(&mut self, origin: String, factor: f64) {
        self.0.retain(|(key, _)| key != &origin);
        if factor != 1.0 {
            if self.0.len() == MAX {
                self.0.remove(0);
            }
            self.0.push((origin, factor));
        }
    }

    fn factor(&self, origin: &str) -> f64 {
        self.0
            .iter()
            .find(|(key, _)| key == origin)
            .map_or(1.0, |row| row.1)
    }
}

impl Serialize for Origins {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(self.0.iter().map(|(key, value)| (key, value)))
    }
}

impl<'de> Deserialize<'de> for Origins {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Rows;
        impl<'de> Visitor<'de> for Rows {
            type Value = Origins;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an origin to zoom factor map")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Origins, M::Error> {
                let mut result = Origins::default();
                while let Some((key, value)) = map.next_entry::<String, serde_json::Value>()? {
                    if result.0.len() < MAX
                        && origin(&key).as_ref() == Some(&key)
                        && let Some(factor) = value.as_f64().filter(|f| (0.25..=5.0).contains(f))
                    {
                        result.set(key, factor);
                    }
                }
                Ok(result)
            }
        }
        deserializer.deserialize_map(Rows)
    }
}

#[derive(Serialize, Deserialize)]
struct Snapshot<T> {
    version: u32,
    origins: T,
}

fn read(root: &Path) -> io::Result<Origins> {
    let path = root.join("zoom.json");
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Origins::default()),
        Ok(meta) if meta.is_file() && meta.len() <= 3 * 1024 * 1024 => (),
        Ok(_) => return Err(io::Error::other("Invalid zoom file")),
        Err(error) => return Err(error),
    }
    let snapshot: Snapshot<Origins> =
        serde_json::from_reader(fs::File::open(path)?.take(3 * 1024 * 1024))?;
    if snapshot.version != 1 {
        return Err(io::Error::other("Unknown zoom version"));
    }
    Ok(snapshot.origins)
}

thread_local! { static LEVELS: RefCell<Origins> = RefCell::default(); }

pub(crate) fn load(root: &Path) {
    match read(root) {
        Ok(origins) => {
            LEVELS.replace(origins);
        }
        Err(error) => eprintln!("Cannot load zoom settings: {error}"),
    }
}

// Chromium shares native zoom across ports on a host. Reapply the selected origin on tab switches.
pub(crate) fn restore_current(browser: &Browser) {
    if let Some(frame) = browser.main_frame() {
        restore(browser, &CefString::from(&frame.url()).to_string());
    }
}

pub(crate) fn restore(browser: &Browser, url: &str) {
    if let Some(origin) = origin(url)
        && let Some(host) = browser.host()
    {
        let level = LEVELS.with_borrow(|levels| levels.factor(&origin)).log(1.2);
        if (host.zoom_level() - level).abs() > 1e-6 {
            host.set_zoom_level(level);
        }
    }
}

pub(crate) fn change(browser: &Browser, direction: i32, private: bool) -> Result<(), &'static str> {
    let host = super::page_host(browser)?;
    let origin = browser
        .main_frame()
        .and_then(|frame| origin(&CefString::from(&frame.url()).to_string()))
        .ok_or("No web page to zoom")?;
    let factor = step(1.2_f64.powf(host.zoom_level()), direction)?;
    host.set_zoom_level(factor.log(1.2));
    if !private {
        let saved = LEVELS.with_borrow_mut(|origins| {
            origins.set(origin, factor);
            DATA_DIR.with_borrow(|root| -> io::Result<()> {
                if let Some(root) = root {
                    let mut temp = tempfile::NamedTempFile::new_in(root)?;
                    serde_json::to_writer(
                        &mut temp,
                        &Snapshot {
                            version: 1,
                            origins: &*origins,
                        },
                    )?;
                    temp.as_file().sync_all()?;
                    temp.persist(root.join("zoom.json"))?;
                }
                Ok(())
            })
        });
        if let Err(error) = saved {
            eprintln!("Cannot save page zoom: {error}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn steps_and_persisted_origins_match_page_ux() {
        for pair in STEPS.windows(2) {
            assert_eq!(step(pair[0], 1), Ok(pair[1]));
            assert_eq!(step(pair[1], -1), Ok(pair[0]));
        }
        assert_eq!(step(0.25, -1), Ok(0.25));
        assert_eq!(step(5.0, 1), Ok(5.0));
        assert_eq!(step(1.33, 0), Ok(1.0));
        assert!(step(1.0, 2).is_err());
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("zoom.json"), r#"{"version":1,"origins":{"http://a.test:42":1.25,"http://a.test:43":0.8,"file:///x":3,"http://a.test/x":2,"http://b.test":7,"http://c.test":null}}"#).unwrap();
        let mut levels = read(root.path()).unwrap();
        assert_eq!(levels.0.len(), 2);
        assert_eq!(levels.factor("http://a.test:42"), 1.25);
        assert_eq!(levels.factor("http://a.test:43"), 0.8);
        levels.set("http://a.test:43".into(), 1.0);
        assert_eq!(levels.0.len(), 1);
        for n in 0..MAX {
            levels.set(format!("https://{n}.test"), 1.5);
        }
        assert_eq!(levels.factor("http://a.test:42"), 1.0);
        assert_eq!(levels.0.len(), MAX);
    }
}
