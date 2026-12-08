// Only the content client sees icon notifications. The shell reads a bounded local PNG.
use cef::*;
use ring::digest::{SHA256, digest};
use std::{
    cell::RefCell,
    collections::HashMap,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use url::Url;

const LIMIT: usize = 32 * 1024;
thread_local! {
    // URL observations last only for the life of each normal tab.
    static PAGES: RefCell<HashMap<i32, (String, String)>> = RefCell::default();
    static PENDING: RefCell<HashMap<String, u64>> = RefCell::default();
    static SERIAL: std::cell::Cell<u64> = const {std::cell::Cell::new(0)};
}

fn origin(raw: &str) -> Option<String> {
    Some(
        Url::parse(&crate::policy::web_url(raw)?)
            .ok()?
            .origin()
            .ascii_serialization(),
    )
}

fn file(dir: &Path, site: &str) -> PathBuf {
    let hash = digest(&SHA256, site.as_bytes());
    let name: String = hash.as_ref().iter().map(|b| format!("{b:02x}")).collect();
    dir.join(format!("favicon-{name}.png"))
}

fn bounded_png(bytes: &[u8]) -> bool {
    if !(33..=LIMIT).contains(&bytes.len()) || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
    {
        return false;
    }
    [16, 20].into_iter().all(|start| {
        (1..=64).contains(&u32::from_be_bytes(
            bytes[start..start + 4].try_into().unwrap(),
        ))
    })
}

pub fn read(dir: &Path, url: &str) -> Option<String> {
    let path = file(dir, &origin(url)?);
    let meta = fs::symlink_metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > LIMIT as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if !bounded_png(&bytes) {
        return None;
    }
    Some(format!(
        "data:image/png;base64,{}",
        CefString::from(&base64_encode(Some(&bytes)))
    ))
}

pub fn forget(id: i32) {
    PAGES.with_borrow_mut(|pages| {
        pages.remove(&id);
    });
}

pub fn cache(browser: &Browser, page: &str, dir: &Path) {
    let Some(site) = origin(page) else { return };
    let icon = PAGES.with_borrow(|pages| {
        pages
            .get(&browser.identifier())
            .filter(|(observed, _)| observed == &site)
            .map(|(_, icon)| icon.clone())
    });
    let (Some(icon), Some(host)) = (icon, browser.host()) else {
        return;
    };
    let sequence = SERIAL.get().wrapping_add(1);
    SERIAL.set(sequence);
    PENDING.with_borrow_mut(|pending| {
        pending.insert(site.clone(), sequence);
    });
    host.download_image(
        Some(&icon.as_str().into()),
        1,
        32,
        0,
        Some(&mut Raster::new(dir.to_path_buf(), site, sequence)),
    );
}

wrap_display_handler! {
    pub struct Icons {}
    impl DisplayHandler {
        fn on_favicon_urlchange(&self, browser: Option<&mut Browser>, urls: Option<&mut CefStringList>) {
            let (Some(browser),Some(urls)) = (browser, urls) else { return };
            forget(browser.identifier());
            let Some(page) = browser.main_frame().map(|f| CefString::from(&f.url()).to_string()) else { return };
            let Some(site) = origin(&page) else { return };
            // The CEF wrapper iterates the original mutable list. Its clone is read-only.
            let Some(icon) = std::mem::take(urls).into_iter().find(|raw| origin(raw).is_some()) else { return };
            PAGES.with_borrow_mut(|pages| {pages.insert(browser.identifier(), (site.clone(), icon));});
            if crate::host::has_favorite_origin(&site) {
                crate::host::DATA_DIR.with_borrow(|dir| {
                    if let Some(dir) = dir { cache(browser, &page, dir); }
                });
            }
        }
    }
}

wrap_download_image_callback! {
    struct Raster { dir: PathBuf, site: String, sequence: u64 }
    impl DownloadImageCallback {
        fn on_download_image_finished(&self, _url: Option<&CefString>, status: i32, image: Option<&mut Image>) {
            if !PENDING.with_borrow_mut(|pending| {
                if pending.get(&self.site) != Some(&self.sequence) { return false; }
                pending.remove(&self.site);
                true
            }) || !(200..300).contains(&status) || !crate::host::has_favorite_origin(&self.site) { return; }
            let mut width = 0;
            let mut height = 0;
            let Some(png) = image.and_then(|img| img.as_png(1.0, 1, Some(&mut width), Some(&mut height))) else { return };
            if png.size() > LIMIT || !(1..=64).contains(&width) || !(1..=64).contains(&height) { return; }
            let mut bytes = vec![0; png.size()];
            if png.data(Some(&mut bytes), 0) != png.size() || !bounded_png(&bytes) { return; }
            let write = || -> io::Result<()> {
                let mut temp = tempfile::NamedTempFile::new_in(&self.dir)?;
                temp.write_all(&bytes)?;
                temp.persist(file(&self.dir, &self.site))?;
                Ok(())
            };
            let _ = write();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cache_keys_are_per_origin_and_bounded_to_raster_images() {
        assert_eq!(
            origin("https://shop.test/a?session=x"),
            origin("https://shop.test/b")
        );
        assert_ne!(origin("http://shop.test"), origin("https://shop.test"));
        assert!(!bounded_png(b"<svg></svg>"));
        let mut img = vec![0; 33];
        img[..16].copy_from_slice(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR");
        img[19] = 32;
        img[23] = 32;
        assert!(bounded_png(&img));
        img[19] = 65;
        assert!(!bounded_png(&img));
    }
}
