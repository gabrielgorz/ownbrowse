#![cfg(feature = "native-vault")]

#[path = "../src/boosts.rs"]
mod boosts;

use boosts::{Proposal, Store};

#[test]
fn seals_the_reviewed_snapshot_for_one_exact_origin() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("approved.json");
    let key = [9; 32];
    let proposal = Proposal::new("Dark", &["*.example.test"], "body { color: red }").unwrap();
    let mut store = Store::open(&path, &key).unwrap();
    assert!(store.approve(&proposal, "https://example.test").is_err());
    assert!(
        store
            .approve(&proposal, "https://fakeexample.test")
            .is_err()
    );
    store
        .approve(&proposal, "https://one.example.test:8443/settings")
        .unwrap();
    let mut store = Store::open(&path, &key).unwrap();
    assert_eq!(
        store.css_for_url("https://one.example.test:8443/other"),
        proposal.css()
    );
    for url in [
        "http://one.example.test:8443",
        "https://one.example.test",
        "https://two.example.test:8443",
        "https://one.example.test:8444",
        "about:blank",
        "blob:https://one.example.test:8443/a",
    ] {
        assert!(store.css_for_url(url).is_empty(), "{url}");
    }
    assert!(Store::open(&path, &[8; 32]).is_err());
    let sealed = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, sealed.replace("color: red", "color: tan")).unwrap();
    assert!(Store::open(&path, &key).is_err());
    std::fs::write(&path, sealed).unwrap();
    store
        .revoke("dark", "https://one.example.test:8443")
        .unwrap();
    assert!(
        Store::open(&path, &key)
            .unwrap()
            .css_for_url("https://one.example.test:8443")
            .is_empty()
    );
}

#[test]
fn rejects_nonlocal_css() {
    for css in [
        "@IMPORT 'remote';",
        "a { background: URL(remote) }",
        "a { background: image('remote') }",
        "a { background: image-set('remote') }",
        "a { background: u\\72l(remote) }",
        "@font-face { src: local(Example) }",
        "a { background: src('remote') }",
        "a { content: \"*/\"; background: url(remote) }",
    ] {
        assert!(
            Proposal::new("Test", &["example.test"], css).is_err(),
            "{css}"
        );
    }
    assert!(
        Proposal::new(
            "Test",
            &["example.test"],
            "@media (width > 1px) { p { color: rgb(0 0 0); content: \"ok\" } }"
        )
        .is_ok()
    );
}

#[test]
fn proposals_are_not_approvals_and_are_revalidated_at_the_store_boundary() {
    let dir = tempfile::tempdir().unwrap();
    let proposals_path = dir.path().join("boosts.json");
    let bad = serde_json::json!({
        "name": "Bad", "sites": ["example.test"], "css": "@import 'example';"
    });
    std::fs::write(
        &proposals_path,
        serde_json::to_vec(&serde_json::json!({"boosts": [
            {"name": " Dark ", "sites": [" EXAMPLE.TEST ", "example.test"], "css": "p { color: red }"},
            {"name": "dark", "sites": ["example.test"], "css": "p { color: blue }"},
            bad.clone(),
        ]})).unwrap(),
    ).unwrap();
    let proposals = Proposal::read(&proposals_path).unwrap();
    assert_eq!(proposals.len(), 1);
    assert_eq!(proposals[0].name(), "Dark");
    assert_eq!(proposals[0].sites(), ["example.test"]);
    let mut store = Store::open(&dir.path().join("approved.json"), &[42; 32]).unwrap();
    assert!(store.css_for_url("https://example.test").is_empty());
    let unchecked = serde_json::from_value::<Proposal>(bad).unwrap();
    assert!(store.approve(&unchecked, "https://example.test").is_err());
}
