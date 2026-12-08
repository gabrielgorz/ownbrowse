const { readFileSync } = require("node:fs");
const assert = require("node:assert/strict");
const { test } = require("node:test");

test("shell loads only local assets and exposes labeled keyboard controls", () => {
  const html = readFileSync(new URL("index.html", `file://${__dirname}/`), "utf8");
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /(?:src|href)="(?:[a-z]+:|\/)/i);
  assert.match(html, /<label for="address"[^>]*>/);
  assert.match(html, /<button[^>]+type="submit"/);
  assert.match(html, /role="status"/);
  for (const label of ["Back", "Forward", "Reload"]) {
    assert.match(html, new RegExp(`<button id="${label.toLowerCase()}"[^>]*aria-label="${label}" disabled>`));
  }
  assert.match(html, /<button id="favorites"[^>]*aria-controls="favorites-panel"/);
  assert.match(html, /<aside id="favorites-panel"[^>]*hidden>[\s\S]*?<\/aside>\s*<main\b/);
});

const vm = require("node:vm");
const tick = () => new Promise(setImmediate);

function hostState(tab, split, urls) {
  return { tab, split, urls, private_tabs: urls.map(() => false), pinned_tabs: urls.map(() => false), navigation: urls.map(url => ({ url: url ?? "", back: false, forward: false })) };
}

function launch(request, ResizeObserver, extraRequest = async () => [], preferencesRequest = async () => null, language = "en", terminalRequest = async () => null, agentRequest = async () => false) {
  const elements = new Map();
  function get(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        attrs: {}, events: {}, dataset: {}, children: [],
        append(...nodes) { this.children.push(...nodes); for (const child of nodes) child.parent = this; },
        prepend(child) { child.parent = this; }, before(child) { child.beforeNode = this; },
        hidden: ["#favorites-panel", "#sessions-panel", "#page-tools-panel", "#permissions-panel", "#downloads-panel", "#settings-panel", "#tabs-sidebar", "#terminal-panel", "#agent-panel"].includes(selector),
        get firstChild() { return this.children?.[0]; },
        replaceChildren(...children) { this.children = children; },
        setAttribute(key, value) { this.attrs[key] = String(value); },
        getAttribute(key) { return this.attrs[key] ?? null; },
        removeAttribute(key) { delete this.attrs[key]; },
        addEventListener(event, handle) { this.events[event] = handle; },
        isConnected: true,
        focus() { this.focused = true; document.activeElement = this; },
        select() { this.selected = true; },
        click() { return this.events.click?.(); },
        showModal() { this.open = true; }, close() { this.open = false; },
      });
    }
    return elements.get(selector);
  }
  function createElement(tag) {
    return {
      tag, contentWindow: tag === "iframe" ? { messages:[], postMessage(data, origin) { this.messages.push({data,origin}); } } : undefined, children: [], events: {}, attrs: {}, dataset: {},
      setAttribute(key, value) { this.attrs[key] = String(value); },
      removeAttribute(key) { delete this.attrs[key]; },
      focus() { this.focused = true; },
      scrollIntoView() {},
      get firstChild() { return this.children[0]; },
      addEventListener(event, handle) { this.events[event] = handle; },
      append(...children) { this.children.push(...children); },
    };
  }
  const timers = new Set();
  let elapsed = 0;
  get.advance = ms => { elapsed += ms; };
  const document = {
    documentElement: get("html"),
    getElementById: id => get("#" + id),
    hidden: false, querySelector: get, querySelectorAll: selector => {
      if (selector !== "#favorites-content .favorite-editor") return [];
      function editors(root) {
        return (root.children ?? []).flatMap(node => node.className === "favorite-editor" ? [node] : editors(node));
      }
      return editors(get("#favorites-content"));
    }, createElement,
    addEventListener: (...args) => get("document").addEventListener(...args),
  };
  get.poll = () => Promise.all([...timers].map(run => run()));
  get.setHidden = hidden => {
    document.hidden = hidden;
    return get("document").events.visibilitychange?.();
  };
  vm.runInNewContext(readFileSync(`${__dirname}/shell.js`, "utf8"), {
    window: { addEventListener: (...args) => get("window").addEventListener(...args), ownbrowse: request && { request: (action, payload) => (action.startsWith("agent_") ? agentRequest : action.startsWith("terminal_") ? terminalRequest : ["preferences", "set_preferences"].includes(action) ? preferencesRequest : ["permissions", "answer_permission", "downloads", "cancel_download"].includes(action) ? extraRequest : request)(action, payload) } }, document, URL, ResizeObserver,
    navigator: { language },
    Date: class extends Date { static now() { return Date.now() + elapsed; } },
    setInterval: run => (timers.add(run), run),
    clearInterval: run => timers.delete(run),
  });
  return get;
}

test("saved spaces open tabs on demand without navigating on snapshot load", async () => {
  const calls = [];
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "sessions") return {
      format: "ownbrowse-cef-session-v1", activeSpace: 7,
      spaces: [{ id: 7, name: "Work", pinnedTabs: [{ url: "https://example.test/", title: "Pinned" }], tabs: [] }],
    };
    return hostState(0, false, ["", ""]);
  });
  await tick();
  await get("#sessions").events.click();
  assert.deepEqual(calls.map(([action]) => action), ["state", "sessions"]);
  const [details] = get("#sessions-content").children;
  assert.equal(details.open, true);
  assert.equal(details.children[0].textContent, "Work");
  assert.equal(details.children[2].textContent, "Pinned tabs");
  await details.children[1].events.click();
  assert.deepEqual(calls.at(-1), ["restore_session", { space: 7 }]);
  await details.children[3].events.click();
  assert.deepEqual(calls.at(-1), ["navigate", { url: "https://example.test/" }]);
});

test("page tools send bounded operations and render history as text", async () => {
  const calls = [];
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "history_page") return [{url: "https://example.test/", title: "<b>Recent</b>"}];
    if (action === "clear_history") return [];
    return hostState(0, false, ["https://example.test/", ""]);
  });
  await tick();
  get("#page-tools").events.click();
  assert.equal(get("#page-find-text").focused, true);
  get("#page-find-text").value = "needle";
  const submit = () => get("#page-find").events.submit({ preventDefault() {} });
  submit();
  await tick();
  assert.deepEqual(calls.at(-1), ["find", { text: "needle", forward: true, next: false }]);
  submit();
  await tick();
  assert.deepEqual(calls.at(-1), ["find", { text: "needle", forward: true, next: true }]);
  await get("#print").events.click();
  assert.deepEqual(calls.at(-1), ["print", {}]);
  await get("#zoom-in").events.click();
  assert.deepEqual(calls.at(-1), ["zoom", { step: 1 }]);
  get("#history-query").value = "recent";
  get("#history-search").events.submit({ preventDefault() {} });
  await tick();
  assert.deepEqual(calls.at(-1), ["history_page", { query: "recent" }]);
  assert.equal(get("#history-results").children[0].children[0].textContent, "<b>Recent</b>");
  await get("#history-clear").events.click();
  assert.deepEqual(get("#history-results").children, []);
});

test("only writable favorites offer adding an observed page and creating folders", async () => {
  const calls = [];
  const snapshot = { format: "ownbrowse-cef-favorites-v1", folders: [], items: [] };
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (["favorites", "favorite_edit"].includes(action)) return snapshot;
    return { ...hostState(0, false, ["https://example.test/request", ""]),
      favorites_writable: true, navigation: [{ url: "https://example.test/actual", title: "Fixture article", back: true, forward: false },
        { url: "", back: false, forward: false }] };
  });
  await tick();
  await get("#favorites").events.click();
  assert.equal(get("#favorite-actions").hidden, false);
  await get("#save-current-page").events.click();
  assert.equal(calls.at(-1)[1].url, "https://example.test/actual");
  assert.equal(calls.at(-1)[1].title, "Fixture article");
  assert.equal(calls.at(-1)[1].op, "addItem");
  get("#favorite-folder-name").value = " Reading ";
  await get("#favorite-new-folder").events.submit({ preventDefault() {} });
  assert.equal(calls.at(-1)[1].op, "addFolder");
  assert.equal(calls.at(-1)[1].name, "Reading");
});

test("reports the shell content rectangle without repainting navigation", async () => {
  const calls = [];
  let resized;
  const get = launch(async (action, payload) => {
    calls.push([action, payload && { ...payload }]);
    if (action === "favorites") return null;
    return hostState(0, false, [null, null]);
  }, class {
    constructor(callback) { resized = callback; }
    observe(element) {
      assert.equal(element, get("main"));
      element.getBoundingClientRect = () => get("#favorites-panel").hidden
        ? { x: 0, y: 88, width: 1080, height: 604 }
        : { x: 240, y: 88, width: 840, height: 604 };
    }
  });
  await tick();
  get("#address").value = "current draft";
  await get("#favorites").events.click();
  resized();
  resized();
  await get("#favorites").events.click();
  resized();
  await tick();
  assert.deepEqual(calls.filter(([action]) => action === "area"), [
    ["area", { x: 240, y: 88, width: 840, height: 604 }],
    ["area", { x: 0, y: 88, width: 1080, height: 604 }],
  ]);
  assert.equal(get("#address").value, "current draft");
});

test("unknown host keeps the controls inert and announces the limitation", async () => {
  const get = launch();
  await tick();
  assert.equal(get("#go").attrs["aria-disabled"], "true");
  assert.match(get("#status").textContent, /not connected/i);
});

test("only sends valid HTTP(S) navigation and renders confirmed host state", async () => {
  const calls = [];
  const get = launch(async (action, payload) => {
    calls.push([action, JSON.stringify(payload)]);
    if (action === "split") throw new Error("not accepted");
    return action === "select"
      ? hostState(1, false, ["", "https://other.test/"])
      : hostState(0, false, [payload.url ?? "", ""]);
  });
  await tick();
  const address = get("#address");
  const submit = () => get("#navigation").events.submit({ preventDefault() {} });
  for (const invalid of ["", "file:///tmp/fixture", "javascript:void(0)", "https://user:pass@site.test/"]) {
    address.value = invalid;
    submit();
    assert.equal(address.attrs["aria-invalid"], "true");
    assert.equal(address.focused, true);
  }
  assert.equal(calls.length, 1);
  for (const [input,url] of [["fixture.test/log","https://fixture.test/log"],["localhost:8080","http://localhost:8080/"]]) {
    address.value = input;
    await submit();
    assert.deepEqual(calls.at(-1), ["navigate", JSON.stringify({url})]);
  }
  address.value = "  https://fixture.test  ";
  submit();
  await tick();
  assert.deepEqual(calls.at(-1), ["navigate", '{"url":"https://fixture.test/"}']);
  assert.equal(get("#pane-first").hidden, true);
  get("#tabs").children[1].events.click();
  await tick();
  assert.deepEqual(calls.at(-1), ["select", '{"tab":1}']);
  assert.equal(get("#tabs").children[1].attrs["aria-pressed"], "true");
  assert.equal(address.value, "https://other.test/");
  get("#split").events.click();
  await tick();
  assert.deepEqual(calls.at(-1), ["split", '{"enabled":true}']);
  assert.equal(get("#split").attrs["aria-pressed"], "false");
  assert.match(get("#status").textContent, /did not confirm/i);
});

test("pending split leaves selection unchanged and empty slots follow the response", async () => {
  let finishSplit;
  const calls = [];
  const get = launch(async action => {
    calls.push(action);
    if (action === "split") return new Promise(resolve => { finishSplit = resolve; });
    return hostState(0, false, [null, null]);
  });
  await tick();
  assert.equal(get("#pane-first").hidden, false);
  assert.equal(get("#pane-second").hidden, true);
  get("#split").events.click();
  get("#tabs").children[1].events.click();
  assert.deepEqual(calls, ["state", "split"]);
  assert.equal(get("#split").attrs["aria-pressed"], "false");
  finishSplit(hostState(0, true, [null, null]));
  await tick();
  assert.equal(get("#split").attrs["aria-pressed"], "true");
  assert.equal(get("#pane-second").hidden, false);
});

test("favorites renders mixed order and nested titles, navigates, and closes with Escape", async () => {
  const calls = [];
  const title = "<b>Literal title</b>";
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "favorites") return {
      format: "ownbrowse-cef-favorites-v1",
      folders: [{ id: "f1", name: "Folder", parent: "", order: 2 },
        { id: "f2", name: "Nested", parent: "f1" }],
      items: [{ title: "Last", url: "https://last.test/" },
        { title, url: "https://first.test/", order: 1 },
        { title: "Child", url: "https://child.test/", folder: "f2" },
        { title: "Invalid", url: "javascript:void(0)" }],
    };
    return hostState(0, false, [payload.url ?? null, null]);
  });
  await tick();
  assert.deepEqual(calls.map(([action]) => action), ["state"]);
  const toggle = get("#favorites");
  const panel = get("#favorites-panel");
  await toggle.events.click();
  assert.equal(toggle.attrs["aria-expanded"], "true");
  assert.equal(panel.hidden, false);
  assert.deepEqual(calls.at(-1), ["favorites", {}]);
  const [list] = get("#favorites-content").children;
  const entries = list.children.map(li => li.children[0]);
  assert.deepEqual(entries.map(node => (node.tag === "details" ? node.firstChild : node).children[1].textContent),
    [title, "Folder", "Last"]);
  assert.equal(entries[0].tag, "button");
  const nested = entries[1].children[1].children[0].children[0];
  assert.equal(nested.tag, "details");
  assert.equal(nested.children[0].children[1].textContent, "Nested");
  await nested.children[1].children[0].children[0].events.click();
  assert.deepEqual(calls.at(-1), ["navigate", { url: "https://child.test/" }]);
  panel.events.keydown({ key: "Escape", preventDefault() {} });
  assert.equal(panel.hidden, true);
  assert.equal(toggle.attrs["aria-expanded"], "false");
  assert.equal(toggle.focused, true);
});

test("favorites reports a missing snapshot without changing the address draft", async () => {
  const get = launch(async action => action === "favorites" ? null
    : hostState(0, false, [null, null]));
  await tick();
  get("#address").value = "draft";
  await get("#favorites").events.click();
  assert.match(get("#favorites-status").textContent ?? "", /no favorites yet/i);
  assert.equal(get("#address").value, "draft");
});

test("browser navigation uses observed URLs and pauses updates without replacing a draft", async () => {
  const calls = [];
  const requested = "https://requested.test/";
  const redirected = "https://redirected.test/";
  const linked = "https://linked.test/";
  const other = "https://other.test/";
  let current = {
    ...hostState(0, true, [requested, other]),
    navigation: [{ url: "", back: false, forward: false }, { url: other, back: false, forward: true }],
  };
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "select") current = { ...current, tab: payload.tab };
    return current;
  });
  await tick();
  const address = get("#address");
  assert.equal(address.value, "");
  assert.equal(get("#pane-first").hidden, true);
  assert.equal(get("#back").disabled, true);
  await get("#back").events.click();
  assert.equal(calls.length, 1);

  const observe = (url, back, forward = false) => {
    current = { ...current, navigation: [{ url, back, forward }, current.navigation[1]] };
  };
  observe(redirected, false);
  await get.poll();
  assert.equal(address.value, redirected);

  address.value = "draft";
  address.events.input();
  observe(linked, true);
  await get.poll();
  assert.equal(address.value, "draft");
  assert.equal(get("#back").disabled, false);
  await get("#back").events.click();
  assert.deepEqual(calls.at(-1), ["back", {}]);
  observe(redirected, false, true);
  await get.poll();
  assert.equal(address.value, "draft");
  assert.equal(get("#forward").disabled, false);
  await get("#forward").events.click();
  assert.deepEqual(calls.at(-1), ["forward", {}]);
  await get("#reload").events.click();
  assert.deepEqual(calls.at(-1), ["reload", {}]);

  const beforeHidden = calls.length;
  await get.setHidden(true);
  await get.poll();
  assert.equal(calls.length, beforeHidden);
  await get.setHidden(false);
  assert.deepEqual(calls.at(-1), ["state", {}]);
  await get("#tabs").children[1].events.click();
  assert.equal(address.value, other);
  assert.equal(get("#back").disabled, true);
  assert.equal(get("#forward").disabled, false);
  assert.equal(get("#split").attrs["aria-pressed"], "true");
});

test("a late background response cannot overwrite a newer tab selection", async () => {
  const urls = ["https://first.test/", "https://second.test/"];
  const initial = hostState(0, true, urls);
  let finishPoll;
  let initialized = false;
  const get = launch(async action => {
    if (action === "select") return hostState(1, true, urls);
    if (initialized) return new Promise(resolve => { finishPoll = resolve; });
    initialized = true;
    return initial;
  });
  await tick();
  const poll = get.poll();
  await get("#tabs").children[1].events.click();
  finishPoll(initial);
  await poll;
  assert.equal(get("#tabs").children[1].attrs["aria-pressed"], "true");
  assert.equal(get("#address").value, urls[1]);
});

test("opens a third tab, selects and closes it, and preserves a draft until the host confirms", async () => {
  const calls = [];
  const urls = ["https://first.test/", "https://second.test/"];
  let current = hostState(1, false, urls);
  let finishOpen;
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "home_tab") return new Promise(resolve => { finishOpen = resolve; });
    if (action === "select") current = { ...current, tab: payload.tab };
    if (action === "close_tab") current = hostState(1, false, urls);
    return current;
  });
  await tick();
  const address = get("#address");
  address.value = "unfinished";
  address.events.input();
  await get.poll();
  assert.equal(address.value, "unfinished");
  const opening = get("#new-tab").events.click?.();
  assert.deepEqual(calls.at(-1), ["home_tab", {}]);
  assert.equal(address.value, "unfinished");
  finishOpen(current = hostState(2, false, [...urls, "https://home.test/"]));
  await opening;
  const tabs = () => get("#tabs").children;
  assert.equal(tabs().length, 3);
  assert.equal(tabs()[2].attrs["aria-pressed"], "true");
  assert.equal(address.value, "https://home.test/");
  assert.equal(get("#pane-first").hidden, true);
  await tabs()[0].events.click();
  assert.equal(address.value, urls[0]);
  await tabs()[2].events.click();
  assert.deepEqual(calls.at(-1), ["select", { tab: 2 }]);
  await get("#close-tab").events.click();
  assert.deepEqual(calls.at(-1), ["close_tab", { tab: 2 }]);
  assert.equal(tabs().length, 2);
  assert.equal(tabs()[1].attrs["aria-pressed"], "true");
  assert.equal(address.value, urls[1]);
});

test("pins only a public web tab and reflects the confirmed host state", async () => {
  let current = { ...hostState(0, false, ["https://first.test/", "https://private.test/", ""]), private_tabs: [false, true, false] };
  const calls = [];
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "set_tab_pinned") current.pinned_tabs[payload.tab] = payload.pinned;
    if (action === "select") current.tab = payload.tab;
    return structuredClone(current);
  });
  await tick();
  const pin = get("#pin-tab");
  assert.equal(pin.attrs["aria-disabled"], "false");
  await pin.events.click();
  assert.deepEqual(calls.at(-1), ["set_tab_pinned", { tab: 0, pinned: true }]);
  assert.equal(pin.attrs["aria-pressed"], "true");
  assert.equal(get("#tabs").children[0].textContent, "Pinned tab 1");
  await pin.events.click();
  assert.equal(pin.attrs["aria-pressed"], "false");
  for (const tab of [1, 2]) {
    await get("#tabs").children[tab].events.click();
    assert.equal(pin.attrs["aria-disabled"], "true");
    await pin.events.click();
    assert.equal(calls.at(-1)[0], "select");
  }
});

test("tab shortcuts respect capacity, the last tab, and extra modifiers", async () => {
  const calls = [];
  let current = hostState(0, false, [null]);
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "home_tab") current = hostState(1, false, [null, null]);
    if (action === "palette_open") return { state: current, tabs: [] };
    if (action === "palette_close") return false;
    return current;
  });
  await tick();
  const shortcut = action => get("document").events["ownbrowse-shortcut"]({detail:{action,page:false}});
  assert.equal(get("#close-tab").attrs["aria-disabled"], "true");
  assert.equal(get("#split").attrs["aria-disabled"], "true");
  await get("#close-tab").events.click();
  await get("#split").events.click();
  assert.deepEqual(calls, [["state", {}]]);
  await shortcut("close-tab");
  assert.deepEqual(calls, [["state", {}]]);
  await shortcut("reopen-tab");
  assert.deepEqual(calls.at(-1), ["reopen_tab", {}]);
  await shortcut("palette-new-tab");
  assert.equal(get("#palette").open, true);
  assert.equal(calls.some(([action]) => action === "new_tab"), false);
  await get("#palette").events.cancel({ preventDefault() {} });
  await get("#new-tab").events.click();
  assert.deepEqual(calls.at(-1), ["home_tab", {}]);
  await shortcut("close-tab");
  assert.deepEqual(calls.at(-1), ["close_tab", { tab: 1 }]);
  current = hostState(199, false, Array(200).fill(null));
  await get.poll();
  assert.equal(get("#tabs").children.length, 200);
  assert.equal(get("#new-tab").attrs["aria-disabled"], "true");
  await shortcut("palette-new-tab");
  assert.equal(get("#palette").open, true);
  get("#palette-input").value = "https://full.test/";
  await get("#palette-input").events.input();
  assert.equal(get("#palette-list").children.some(row => row.firstChild.textContent === "https://full.test/"), false);
  await get("#palette").events.cancel({ preventDefault() {} });
  const before = calls.length;
  await get("#new-tab").events.click();
  assert.equal(calls.length, before);
});

test("private tab is marked and cannot edit favorites without losing the folder draft", async () => {
  const calls = [];
  const normal = { ...hostState(0, false, ["https://example.test/"]), favorites_writable: true };
  const privateTab = { ...hostState(1, false, ["https://example.test/", "https://private.test/"]),
    favorites_writable: true, private_tabs: [false, true] };
  const snapshot = { format: "ownbrowse-cef-favorites-v1", folders: [],
    items: [{ url: "https://example.test/", title: "Example" }] };
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "favorites") return snapshot;
    if (action === "new_private_tab") return privateTab;
    return action === "select" ? { ...privateTab, tab: 0 } : normal;
  });
  await tick();
  await get("#favorites").events.click();
  get("#favorite-folder-name").value = "Draft";
  const editor = get("#favorites-content").children[0].children[0].children[1];
  editor.open = true;
  editor.events.toggle();
  editor.children[1].children[0].value = "Edited title";
  await get("#new-private-tab").events.click();
  assert.deepEqual(calls.at(-1), ["new_private_tab", {}]);
  assert.equal(get("#tabs").children[1].textContent, "Private tab 2");
  assert.equal(get("#private-indicator").hidden, false);
  assert.equal(get("#save-current-page").disabled, true);
  assert.equal(editor.hidden, true);
  await get("#save-current-page").events.click();
  await get("#favorite-new-folder").events.submit({ preventDefault() {} });
  assert.equal(calls.some(([action]) => action === "favorite_edit"), false);
  await get("#tabs").children[0].events.click();
  assert.equal(editor.hidden, false);
  assert.equal(editor.children[1].children[0].value, "Edited title");
  assert.equal(get("#favorite-folder-name").value, "Draft");
});

test("permission polling preserves controls and drafts and sends only a bound user decision", async () => {
  const calls = [];
  const prompt = { id: "7", browser: 3, frame: "frame", origin: "https://origin.test",
    permissions: ["camera"], can_remember: true };
  let prompts = [prompt];
  const get = launch(async () => hostState(0, false, ["https://page.test/"]), undefined, async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "answer_permission") { prompts = []; return true; }
    return prompts;
  });
  await tick();
  await get.poll();
  assert.equal(get("#permissions-panel").hidden, false);
  const [row] = get("#permission-list").children;
  assert.equal(row.children[0].textContent, "https://origin.test");
  assert.equal(row.children[1].textContent, "Camera");
  const [remember, , deny] = row.children[2].children;
  remember.children[0].checked = true;
  get("#address").value = "unfinished";
  get("#address").events.input();
  await get.poll();
  assert.equal(get("#permission-list").children[0], row);
  assert.equal(get("#address").value, "unfinished");
  assert.equal(calls.some(([action]) => action === "answer_permission"), false);
  await deny.events.click();
  assert.deepEqual(calls.find(([action]) => action === "answer_permission"),
    ["answer_permission", { id: "7", browser: 3, frame: "frame", origin: "https://origin.test",
      decision: "deny", remember: true }]);
  assert.equal(get("#permissions-panel").hidden, true);
  prompts = [{ ...prompt, origin: "<img src=x>", can_remember: false }];
  await get.poll();
  assert.equal(get("#permissions-panel").hidden, true);
});

test("downloads are fetched only when visible, render names literally and cancel by ID", async () => {
  const calls = [];
  const entry = { id: 42, name: "<img src=x>", status: "inProgress", receivedBytes: 12, totalBytes: 40 };
  let canceled = false;
  const get = launch(async () => hostState(0, false, [""]), undefined, async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "cancel_download") canceled = true;
    return [{ ...entry, status: canceled ? "canceled" : entry.status }];
  });
  await tick();
  await get.poll();
  assert.deepEqual(calls, []);
  await get("#downloads").events.click();
  const [row] = get("#download-list").children;
  assert.equal(row.children[0].textContent, entry.name);
  assert.match(row.children[1].textContent, /12.*40/);
  await get.poll();
  assert.equal(get("#download-list").children[0], row);
  await row.children[2].events.click();
  assert.deepEqual(calls.at(-1), ["cancel_download", { id: 42 }]);
  assert.equal(get("#download-list").children[0].children[2].textContent, "Remove from list");
});

test("changing download context clears rows, filters and outstanding cancellation results", async () => {
  const entry = { id: 42, name: "Normal file", status: "inProgress", receivedBytes: 1 };
  let current = { ...hostState(0, false, ["", ""]), private_tabs: [false, true] };
  let release;
  const get = launch(async (action, payload) => {
    if (action === "select") current = { ...current, tab: payload.tab };
    return current;
  }, undefined, async action => {
    if (action === "cancel_download") return new Promise(resolve => { release = resolve; });
    return current.tab === 0 ? [entry] : [];
  });
  await tick();
  await get("#downloads").events.click();
  get("#download-search").value = "Normal";
  get("#download-search").events.input();
  const pending = get("#download-list").children[0].children[2].events.click();
  await get("#tabs").children[1].events.click();
  assert.equal(get("#download-list").children.length, 0);
  assert.equal(get("#download-search").value, "");
  release([{ ...entry, status: "canceled" }]);
  await pending;
  assert.equal(get("#download-list").children.length, 0);
});

test("late permission lists are discarded after switching tabs and private decisions cannot persist", async () => {
  const calls = [];
  const prompt = { id: "7", browser: 3, frame: "old", origin: "https://old.test",
    permissions: ["camera"], can_remember: true };
  let current = { ...hostState(0, false, ["https://old.test/", "https://private.test/"]),
    private_tabs: [false, true] };
  let resolveOld;
  const get = launch(async (action, payload) => {
    if (action === "select") current = { ...current, tab: payload.tab };
    return current;
  }, undefined, async (action, payload) => {
    if (action === "answer_permission") {
      calls.push({ ...payload });
      return true;
    }
    if (current.tab === 0) return new Promise(resolve => { resolveOld = resolve; });
    return [{ ...prompt, id: "8", browser: 4, frame: "private", origin: "https://private.test" }];
  });
  await tick();
  const oldPoll = get.poll();
  await tick();
  await get("#tabs").children[1].events.click();
  resolveOld([prompt]);
  await oldPoll;
  assert.equal(get("#permissions-panel").hidden, true);
  await get.poll();
  const [row] = get("#permission-list").children;
  assert.equal(row.children[0].textContent, "https://private.test");
  const [allow, deny] = row.children[2].children;
  assert.equal(allow.textContent, "Allow");
  await deny.events.click();
  assert.deepEqual(calls, [{ id: "8", browser: 4, frame: "private", origin: "https://private.test",
    decision: "deny", remember: false }]);
});

test("Settings applies confirmed preferences, keeps the address draft and moves the existing tabs", async () => {
  const calls = [];
  const initial = { theme: "system", tab_layout: "arc", language: "auto", search: "https://example.test/?q=%s" };
  const get = launch(async (action, payload) => {
    if (action === "search") {
      calls.push([action, { ...payload }]);
      return hostState(0, false, ["https://example.test/?q=fixture"]);
    }
    return hostState(0, false, [null]);
  }, undefined, undefined, async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "preferences") return initial;
    if (payload.search === "invalid") throw new Error("Rejected");
    return { ...payload, theme: "light" };
  }, "pt-BR");
  await tick();
  assert.deepEqual(calls, [["preferences", {}]]);
  assert.equal(get("html").dataset.theme, "system");
  assert.equal(get("html").lang, "pt-BR");
  const tabs = get("#tabs");
  const first = tabs.children[0];
  assert.equal(first.textContent, "Aba 1");
  assert.equal(tabs.parent, get("#tabs-sidebar"));
  const address = get("#address");
  address.value = " fixture words ";
  address.events.input();
  get("#settings").events.click();
  assert.equal(get("#pref-search").value, initial.search);
  get("#pref-theme").value = "dark";
  get("#pref-tab_layout").value = "top";
  get("#pref-language").value = "en";
  const submit = () => get("#settings-form").events.submit({ preventDefault() {} });
  assert.equal(get("#pref-spellcheck").checked, true);
  get("#pref-spellcheck").checked = false;
  get("#pref-search").value = "invalid";
  await submit();
  assert.equal(get("html").dataset.theme, "system");
  assert.match(get("#settings-status").textContent, /salvar/i);
  assert.equal(get("#pref-search").value, "invalid");
  get("#pref-search").value = "https://other.test/?q=%s";
  get("#pref-history").checked = false;
  await submit();
  const [savedAction, savedPrefs] = calls.at(-1);
  assert.equal(savedAction, "set_preferences");
  for (const [key, value] of Object.entries({
    theme: "dark", tab_layout: "top", language: "en", search: "https://other.test/?q=%s",
    agent_provider: "auto", spellcheck: false, history: false, session_per_space: true,
    restore_tabs: true, sleep_after_min: 30, archive_after_hours: 0,
    restore_tabs: true, sleep_after_min: 30, archive_after_hours: 0,
  })) assert.equal(savedPrefs[key], value, key);
  assert.equal(get("html").dataset.theme, "light");
  assert.equal(get("#pref-theme").value, "light");
  assert.equal(get("html").lang, "en");
  assert.equal(tabs.parent, get("#toolbar-controls"));
  assert.equal(get("#tabs-sidebar").hidden, true);
  assert.equal(tabs.children[0], first);
  assert.equal(first.textContent, "Tab 1");
  assert.equal(address.value, " fixture words ");
  await get("#navigation").events.submit({ preventDefault() {} });
  assert.deepEqual(calls.at(-1), ["search", { query: "fixture words" }]);
  assert.equal(address.value, "https://example.test/?q=fixture");
});

test("saving open tabs updates Saved spaces without opening tabs and reports host refusal", async () => {
  const calls = [];
  let reject = false;
  const snapshot = { format: "ownbrowse-cef-session-v1", spaces: [
    { name: "Saved", pinnedTabs: [], tabs: [{ url: "https://saved.test/", title: "Saved tab" }] },
  ] };
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "sessions") return null;
    if (action === "save_session") {
      if (reject) throw new Error("No dedicated CEF folder");
      return snapshot;
    }
    return hostState(0, false, [null]);
  });
  await tick();
  await get("#sessions").events.click();
  await get("#save-session").events.click();
  assert.deepEqual(calls.map(([action]) => action), ["state", "sessions", "save_session"]);
  assert.deepEqual(calls.at(-1), ["save_session", {}]);
  const [space] = get("#sessions-content").children;
  reject = true;
  await get("#save-session").events.click();
  assert.match(get("#sessions-status").textContent, /could not save/i);
  assert.equal(get("#sessions-content").children[0], space);
  await space.children[1].events.click();
  assert.deepEqual(calls.at(-1), ["navigate", { url: "https://saved.test/" }]);
});

test("terminal binds xterm input and resize to the visible session and drops it in private", async () => {
  const calls = [];
  let running = false, approved = false, tab = 0;
  const profile = () => [{ id:"sh-id", command:"/fixture/sh", cwd:"/fixture/home", args:["two words"], installed:true, approved }];
  const get = launch(async (action, payload) => {
    if (action === "select") tab = payload.tab;
    return { ...hostState(tab, false, [null, null]), active_space:1, private_tabs:[false, true] };
  }, undefined, undefined, undefined, "en", async (action, payload) => {
    calls.push([action, {...payload}]);
    if (action === "terminal_profiles") return profile();
    if (action === "terminal_approve") { approved = true; return profile(); }
    if (action === "terminal_revoke") { running = approved = false; return profile(); }
    if (action === "terminal_open") running = approved;
    if (action === "terminal_close") running = false;
    const text = running ? "<b>literal</b>" : "";
    return {available:true, running, text:payload.after ? "" : text, from:payload.after || 0, end:text.length,
      session:running ? 3 : undefined, sessions:running ? [{id:3,name:"sh",profile:"sh-id"}] : []};
  });
  await tick();
  const toggle = get("#terminal");
  assert.equal(toggle.disabled, false);
  await toggle.click();
  assert.match(get("#terminal-review").textContent, /fixture\/sh[\s\S]*\["two words"\][\s\S]*fixture\/home/);
  assert.equal(get("#terminal-open").disabled, true);
  await get("#terminal-open").click();
  assert.equal(calls.some(([action]) => action === "terminal_open"), false);
  await get("#terminal-approve").click();
  await get("#terminal-open").click();
  assert.deepEqual(calls.at(-1), ["terminal_open", {profile:"sh-id",space:1}]);
  const frame = get("#terminal-output").firstChild;
  assert.equal(frame.src, "ownbrowse://terminal/terminal.html");
  const message = (data, source = frame.contentWindow, origin = "ownbrowse://terminal") =>
    get("window").events.message({source,origin,data});
  await message({type:"ready"});
  await tick();
  assert.equal(frame.contentWindow.messages[0].data.text, "<b>literal</b>");
  await message({type:"input", text:"\x03\x1b[A"});
  assert.deepEqual(calls.at(-1), ["terminal_write", {session:3,text:"\x03\x1b[A"}]);
  await message({type:"resize", cols:98, rows:35});
  assert.deepEqual(calls.at(-1), ["terminal_resize", {session:3,cols:98,rows:35}]);
  let count = calls.length;
  await message({type:"input", text:"wrong"}, {});
  await message({type:"input", text:"wrong"}, frame.contentWindow, "ownbrowse://interface");
  assert.equal(calls.length, count);
  await get("#tabs").children[1].events.click();
  assert.equal(toggle.disabled, true);
  assert.equal(get("#terminal-panel").hidden, true);
  count = calls.length;
  await message({type:"input", text:"late"});
  await get.poll();
  assert.equal(calls.length, count);
  await get("#tabs").children[0].events.click();
  await toggle.click();
  assert.ok(get("#terminal-output").firstChild);
  await get("#terminal-close").click();
  assert.equal(get("#terminal-confirm").open, true);
  await get("#terminal-keep").click();
  assert.ok(!calls.some(([a]) => a === "terminal_close"));
  await get("#terminal-close").click();
  await get("#terminal-stop").click();
  assert.deepEqual(calls.at(-1), ["terminal_close", {session:3}]);
  assert.equal(get("#terminal-output").firstChild, undefined);
  await get("#terminal-revoke").click();
  assert.equal(get("#terminal-open").disabled, true);
});

test("Settings lists terminal profiles and reviews the selected executable and directory", async () => {
  const calls = [];
  const rows = [
    { id: "one", command: "/fixture/sh", cwd: "/fixture/home", installed: true, approved: true },
    { id: "two", command: "/fixture/bash", cwd: "/fixture/work", installed: true, approved: false },
    { id: "old", command: "/gone/sh", cwd: "/old/home", installed: false, approved: true },
  ];
  const get = launch(async () => hostState(0, false, [null]), undefined, undefined, undefined, "en", async (action, args) => {
    calls.push([action, { ...args }]);
    return action === "terminal_profiles" ? rows : { available: true, running: false, text: "" };
  });
  await tick();
  await get("#settings-terminal").events.click();
  const select = get("#terminal-profile");
  assert.equal(select.children.length, 3);
  assert.equal(select.value, "one");
  select.value = "two";
  select.events.change();
  assert.match(get("#terminal-review").textContent, /bash[\s\S]*work/);
  assert.equal(get("#terminal-open").disabled, true);
  assert.equal(get("#terminal-approve").disabled, false);
  select.value = "old";
  select.events.change();
  assert.equal(get("#terminal-approve").disabled, true);
  assert.equal(get("#terminal-open").disabled, true);
  assert.equal(get("#terminal-revoke").disabled, false);
  assert.equal(calls.some(([action]) => action === "terminal_open" || action === "terminal_approve"), false);
});

test("terminal stays disabled when unavailable", async () => {
  const get = launch(async () => hostState(0, false, [null]), undefined, undefined, undefined, "en",
    async () => ({ available: false, text: "", running: false }));
  await tick();
  assert.equal(get("#terminal").disabled, true);
  await get("#terminal").events.click();
  assert.equal(get("#terminal-panel").hidden, true);
});

test("agent requires capability, manual approval and explicit undo, and can cancel a pending ask", async () => {
  const calls = [];
  const replies = new Map();
  let privateTab = false;
  let available = false;
  let id = 0;
  const review = { token: "review-token", command: "/test/agent  --safe", folder: "/test/<folder>" };
  const change = "1234567890123";
  const get = launch(async () => ({
    ...hostState(0, false, ["https://page.test/"]), private_tabs: [privateTab],
  }), undefined, undefined, undefined, undefined, undefined, async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "agent_available") return available;
    if (action === "agent_take") return replies.get(payload.id) ?? null;
    return ++id;
  });
  const click = selector => get(selector).events.click();
  const finish = async (result, ok = true) => {
    replies.set(id, { ok, result });
    await get.poll();
  };
  await tick();
  assert.equal(get("#agent").hidden, true);
  assert.deepEqual(calls, [["agent_available", {}]]);

  // Re-enter a normal tab to check capability again.
  privateTab = true;
  await get.poll();
  assert.equal(calls.length, 1);
  available = true;
  privateTab = false;
  await get.poll();
  assert.equal(get("#agent").hidden, false);
  get("#address").value = "address draft";
  get("#address").events.input();
  await click("#agent");
  assert.deepEqual(calls.at(-1), ["agent_state", {}]);
  await finish({ approved: false, available: true });
  await click("#agent-prepare");
  await get.poll();
  assert.deepEqual(calls.at(-1), ["agent_take", { id }]);
  await finish(review);
  assert.equal(get("#agent-command").textContent, review.command);
  assert.equal(get("#agent-folder").textContent, review.folder);
  assert.equal(calls.some(([action]) => action === "agent_approve"), false);
  await click("#agent-approve");
  assert.deepEqual(calls.at(-1), ["agent_approve", { token: review.token }]);
  await finish(true);
  get("#agent-text").value = "typed request";
  const ask = () => get("#agent-form").events.submit({ preventDefault() {} });
  await ask();
  const askId = id;
  assert.deepEqual(calls.at(-1), ["agent_ask", { text: "typed request" }]);
  await get.poll();
  assert.equal(get("#agent-cancel").disabled, false);
  await click("#agent-cancel");
  assert.deepEqual(calls.at(-1), ["agent_cancel", {}]);
  await finish(true);
  replies.set(askId, { ok: true, result: {
    id: change, canUndo: true, output: "<img src=x>", diff: { added: ["<b>file</b>"] },
  } });
  await get.poll();
  assert.equal(get("#agent-output").textContent, "<img src=x>");
  assert.match(get("#agent-diff").textContent, /<b>file<\/b>/);
  assert.equal(calls.some(([action]) => action === "agent_undo"), false);
  await click("#agent-undo");
  assert.deepEqual(calls.at(-1), ["agent_undo", { change }]);
  await finish({ restored: 1 });
  assert.equal(get("#agent-undo").disabled, true);
  assert.equal(get("#address").value, "address draft");

  const beforePrivate = calls.length;
  privateTab = true;
  await get.poll();
  await click("#agent");
  await ask();
  assert.equal(get("#agent-panel").hidden, true);
  assert.equal(get("#agent").hidden, true);
  assert.equal(get("#agent-text").value, "typed request");
  assert.equal(calls.length, beforePrivate);
});

test("a delayed agent availability reply cannot expose the panel in private", async () => {
  let privateTab = false;
  let resolveAvailability;
  const get = launch(async () => ({
    ...hostState(0, false, [""]), private_tabs: [privateTab],
  }), undefined, undefined, undefined, undefined, undefined, action => {
    assert.equal(action, "agent_available");
    return new Promise(resolve => { resolveAvailability = resolve; });
  });
  await tick();
  privateTab = true;
  await get.poll();
  resolveAvailability(true);
  await tick();
  assert.equal(get("#agent").hidden, true);
  assert.equal(get("#agent").disabled, true);
  assert.equal(get("#agent-panel").hidden, true);
});

test("bookmarks import shows the selected preview before writing", async () => {
  const calls = [];
  let preview = { count: 1, sample: [["Documentation", "example.test"]] };
  const get = launch(async action => {
    calls.push(action);
    if (action === "import_favorites_status") return preview;
    if (action === "confirm_import_favorites") return { format: "ownbrowse-cef-favorites-v1", folders: [], items: [] };
    return hostState(0, false, [""]);
  });
  await tick();
  await get("#import-favorites").events.click();
  assert.match(get("#import-summary").textContent, /Documentation \(example\.test\)/);
  assert.equal(calls.includes("confirm_import_favorites"), false);
  await get("#import-confirm").events.click();
  assert.equal(calls.at(-1), "confirm_import_favorites");
  assert.equal(get("#import-preview").hidden, true);
  preview = { count: 0, folderCount: 2, sample: [] };
  await get("#import-favorites").events.click();
  assert.match(get("#import-summary").textContent, /2 folders to import/);
  assert.equal(get("#import-confirm").disabled, false);
  await get("#import-confirm").events.click();
  preview.folderCount = 0;
  await get("#import-favorites").events.click();
  assert.equal(get("#import-confirm").disabled, true);
});

test("Boosts show the origin and require an explicit approval on a normal tab", async () => {
  const calls = [];
  const url = "https://example.test:8443/docs";
  let current = hostState(0, false, [url]);
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    return current;
  });
  await tick();
  assert.equal(get("#boost-target").textContent, "https://example.test:8443");
  get("#boost-name").value = "Reading";
  get("#boost-css").value = "main { max-width: 70ch }";
  await get("#boost-approve").events.click();
  assert.deepEqual(calls.at(-1), ["approve_boost", { name: "Reading", url, css: "main { max-width: 70ch }" }]);
  current = { ...current, private_tabs: [true] };
  await get.poll();
  const count = calls.length;
  await get("#boost-approve").events.click();
  assert.equal(calls.length, count);
});

test("switching live spaces resets the address draft and sending a new space requires a name", async () => {
  const calls = [];
  const spaces = [{ id: 1, name: "Work", private: false }, { id: 2, name: "Reading", private: false }];
  const initial = { ...hostState(0, false, ["https://work.test/"]), spaces, active_space: 1 };
  const next = { ...hostState(0, false, ["https://reading.test/"]), spaces, active_space: 2 };
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    return action === "switch_space" ? next : initial;
  });
  await tick();
  assert.equal(get("#space-list").children[0].children[0].attrs["aria-pressed"], "true");
  get("#address").value = "unfinished";
  get("#address").events.input();
  await get("#space-list").children[1].children[0].events.click();
  assert.deepEqual(calls.at(-1), ["switch_space", { space: 2 }]);
  assert.equal(get("#address").value, "https://reading.test/");
  get("#space-name").value = "  ";
  await get("#create-space").events.submit({ preventDefault() {} });
  assert.equal(calls.at(-1)[0], "switch_space");
  get("#space-name").value = "New";
  get("#space-private").checked = true;
  await get("#create-space").events.submit({ preventDefault() {} });
  assert.deepEqual(calls.at(-1), ["create_space", { name: "New", private: true }]);
});

test("password controls submit no secret and become unavailable in private space", async () => {
  const requests = [];
  let current = hostState(0, false, ["https://example.test/"]);
  const get = launch(async (action, payload) => {
    requests.push([action, { ...payload }]);
    if (action === "vault_state") return { available: true };
    if (action === "vault_fill") return { accepted: true };
    return current;
  });
  await tick();
  get("#vault").open = true;
  get("#vault").events.toggle();
  await tick();
  assert.equal(get("#vault-fill").disabled, false);
  await get("#vault-fill").events.click();
  assert.ok(requests.some(([action, payload]) => action === "vault_fill" && Object.keys(payload).length === 0));
  current = { ...current, active_space: 2, private_tabs: [true] };
  await get.poll();
  assert.equal(get("#vault-fill").disabled, true);
});

test("password controls bind the chosen account to its document and import only after confirmation", async () => {
  const choices = [{id:"one",username:"First"},{id:"two",username:"Second"}];
  const hint = { document:"active-document", choices, offer:{id:"offer",origin:"https://example.test",update:true} };
  const model = { available:true, enabled:true, entries:[], never:[], hint };
  const calls = [];
  const get = launch(async (action, payload) => {
    if (action === "vault_manage") {
      calls.push({...payload});
      if (payload.op === "pick_import") model.preview = [2,1,0];
      if (payload.op === "cancel_import" || payload.op === "import") delete model.preview;
      return {...model};
    }
    if (action === "vault_state") return {...model};
    return {...hostState(0,false,["https://example.test"]), vault_hint:hint};
  });
  await tick();
  assert.equal(get("#vault-offer-save").textContent,"Update login");
  await get("#vault-offer-later").click();
  assert.deepEqual(calls.pop(),{op:"answer",offer:"offer",choice:"later"});
  await get("#vault-fill-active").click();
  assert.equal(get("#vault-account").focused,true);
  assert.equal(calls.length,0);
  get("#vault-account").value = "two";
  await get("#vault-fill-active").click();
  assert.deepEqual(calls.pop(),{op:"choose",id:"two",document:"active-document"});
  get("#vault").open = true;
  await get("#vault").events.toggle();
  calls.length = 0;
  await get("#vault-import-file").click();
  assert.equal(get("#vault-preview").hidden,false);
  assert.equal(get("#vault-preview-counts").textContent,"2 to import, 1 duplicates, 0 invalid");
  await get("#vault-cancel-import").click();
  assert.equal(get("#vault-preview").hidden,true);
  await get("#vault-import-file").click();
  await get("#vault-import").click();
  assert.deepEqual(calls.map(x=>x.op),["pick_import","cancel_import","pick_import","import"]);
});

test("checking for updates does not download without the separate button", async () => {
  const calls = [];
  const get = launch(async action => {
    calls.push(action);
    if (action === "update_poll") return calls.includes("update_download")
      ? { file: "installer.dmg" } : { version: "1.0.0" };
    return hostState(0, false, [""]);
  });
  await tick();
  await get("#update-check").events.click();
  assert.equal(calls.includes("update_download"), false);
  assert.equal(get("#update-download").hidden, false);
  await get("#update-download").events.click();
  assert.match(get("#update-status").textContent, /updates\/installer\.dmg/);
  assert.equal(get("#update-reveal").hidden, false);
  await get("#update-reveal").events.click();
  assert.deepEqual(calls.slice(-2), ["update_reveal", "update_poll"]);

});

test("Arc places an open Favorites tree between pinned and regular tabs and remembers its toggle", async () => {
  const prefs = { theme: "dark", language: "en", tab_layout: "arc", search: "https://example.test/?q=%s",
    favorites_view: "list", show_logo: false,
    quick_links: Array.from({ length: 8 }, (_, n) => ({ title: "<Site " + n + ">", url: "https://example.test/" + n })),
  };
  let pinned = true;
  const calls = [];
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "favorites") return { format: "ownbrowse-cef-favorites-v1", folders: [], items: [] };
    if (action === "set_tab_pinned") pinned = !pinned;
    return { ...hostState(0, false, ["https://www.pinned.test/", ""]), pinned_tabs: [pinned, false] };
  }, undefined, undefined, async (action, payload) => action === "preferences" ? prefs : payload);
  await tick();
  const panel = get("#favorites-panel"), toggle = get("#favorites");
  assert.equal(panel.hidden, false);
  assert.equal(toggle.attrs["aria-expanded"], "true");
  assert.deepEqual(get("#tabs-sidebar").children.slice(-4), [toggle, panel, get("#tabs"), get("#sidebar-logo")]);
  const quickLinks = get("#quick-links");
  assert.equal(quickLinks.hidden, false);
  assert.equal(quickLinks.children.length, 8);
  assert.equal(quickLinks.children[7].textContent, "<Site 7>");
  assert.equal(get("#sidebar-logo").hidden, true);
  assert.equal(get("#pinned-tabs").dataset.view, "list");
  await quickLinks.children[7].events.click();
  assert.deepEqual(calls.at(-1), ["quick_link", { index: 7 }]);
  const [pin] = get("#pinned-tabs").children;
  assert.equal(pin.attrs["aria-label"], "Pinned tab 1 · pinned.test");
  assert.equal(get("#tabs").children.length, 1);
  await get("#pin-tab").events.click();
  assert.deepEqual(get("#pinned-tabs").children, []);
  assert.equal(get("#tabs").firstChild, pin);
  await toggle.events.click();
  get("#settings").events.click();
  async function layout(value) {
    get("#pref-tab_layout").value = value;
    await get("#settings-form").events.submit({ preventDefault() {} });
  }
  await layout("top");
  assert.equal(toggle.beforeNode, get("#sessions"));
  assert.equal(panel.beforeNode, get("#sessions-panel"));
  assert.equal(panel.hidden, true);
  await layout("arc");
  assert.equal(toggle.attrs["aria-expanded"], "false");
  await toggle.events.click();
  assert.equal(panel.hidden, false);
});

test("favorite editors preserve automatic titles, rename folders, and keep keyboard focus after a move", async () => {
  const url = "https://www.site.test", page = { url, title: "www.site.test/long/imported/path", t: 0 };
  const folder = { id: "f1", parent: "", name: "Books", order: 0 };
  const nested = { id: "f2", parent: "f1", name: "Next" };
  const snapshot = { format: "ownbrowse-cef-favorites-v1", folders: [folder, nested], items: [page] };
  const edits = [];
  const get = launch(async (action, payload) => {
    if (action === "favorite_edit") {
      edits.push(JSON.parse(JSON.stringify(payload)));
      if (payload.op === "move") page.folder = payload.parent;
      if (payload.op === "updateItem") page.icon = payload.icon;
      if (payload.op === "renameFolder") folder.name = payload.name;
    }
    if (["favorites", "favorite_edit"].includes(action)) return structuredClone(snapshot);
    return { ...hostState(0, false, [null]), favorites_writable: true };
  });
  await tick();
  await get("#favorites").events.click();
  const root = () => get("#favorites-content").firstChild.children;
  const openEditor = li => { const editor = li.children[1]; editor.open = true; editor.events.toggle(); return editor; };
  const primary = root()[1].firstChild;
  assert.equal(primary.title, "site.test");
  assert.equal(primary.children[0].textContent, "S");
  root()[0].firstChild.open = true;
  let form = openEditor(root()[1]).children[1];
  form.children[1].value = "spark";
  await form.events.submit({ preventDefault() {} });
  assert.deepEqual(edits.at(-1), { op: "updateItem", url, title: null, icon: "spark" });
  assert.equal(root()[1].firstChild.children[0].dataset.icon, "spark");
  assert.equal(root()[0].firstChild.open, true);
  form = openEditor(root()[0]).children[1];
  form.children[0].value = "Read later";
  await form.events.submit({ preventDefault() {} });
  assert.deepEqual(edits.at(-1), { op: "renameFolder", id: "f1", name: "Read later" });
  assert.equal(root()[0].firstChild.firstChild.title, "Read later");
  assert.deepEqual(openEditor(root()[0]).children[2].children.map(option => option.value), [""]);
  const editor = openEditor(root()[1]), select = editor.children[2];
  assert.equal(select.children[2].textContent, "Read later / Next");
  select.value = "f2";
  select.events.change();
  await editor.children[3].events.click();
  assert.deepEqual(edits.at(-1), { op: "move", node: { kind: "item", url }, parent: "f2", index: 0 });
  const childFolder = root()[0].firstChild.children[1].firstChild.firstChild;
  assert.equal(childFolder.open, true);
  assert.equal(childFolder.children[1].firstChild.children[1].firstChild.focused, true);
});

test("favorite dragging and keyboard reordering send mixed sibling indices after removal", async () => {
  const folder = { id: "f1", parent: "", name: "Folder", order: 1 };
  const child = { id: "f2", parent: "f1", name: "Child" };
  const url = "https://first.test", last = "https://last.test/";
  const snapshot = { format: "ownbrowse-cef-favorites-v1", folders: [folder, child], items: [
    { url, title: "https://title.chosen.test/", customTitle: true, order: 0 }, { url: last, order: 2 },
  ] };
  const edits = [];
  let readonly = false;
  const get = launch(async (action, payload) => {
    if (action === "favorite_edit") edits.push(JSON.parse(JSON.stringify(payload)));
    if (["favorites", "favorite_edit"].includes(action)) return snapshot;
    return { ...hostState(0, false, [null]), favorites_writable: !readonly };
  });
  await tick();
  await get("#favorites").events.click();
  const rows = () => get("#favorites-content").firstChild.children;
  assert.equal(rows()[0].firstChild.title, "https://title.chosen.test/");
  const event = { preventDefault() {}, stopPropagation() {}, clientY: 29,
    dataTransfer: { types: [], setData(type) { this.types = [type]; } } };
  const drag = control => control.events.dragstart(event);
  async function drop(control, y) {
    control.getBoundingClientRect = () => ({ top: 0, height: 30 });
    event.clientY = y;
    control.events.dragover(event);
    await control.events.drop(event);
  }
  const source = { kind: "item", url };
  await drop(rows()[2].firstChild, 29);
  assert.deepEqual(edits, []);
  drag(rows()[0].firstChild);
  assert.equal(get("#favorite-root-drop").hidden, false);
  await drop(rows()[2].firstChild, 29);
  assert.deepEqual(edits.pop(), { op: "move", node: source, parent: "", index: 2 });
  assert.equal(get("#favorite-root-drop").hidden, true);
  drag(rows()[0].firstChild);
  await drop(rows()[1].firstChild.firstChild, 15);
  assert.deepEqual(edits.pop(), { op: "move", node: source, parent: "f1", index: 1 });
  const folderControl = rows()[1].firstChild.firstChild;
  const childControl = rows()[1].firstChild.children[1].firstChild.firstChild.firstChild;
  drag(folderControl);
  await drop(childControl, 15);
  assert.deepEqual(edits, []);
  drag(childControl);
  await drop(get("#favorite-root-drop"), 0);
  assert.deepEqual(edits.pop(), { op: "move", node: { kind: "folder", id: "f2" }, parent: "", index: 3 });
  for (const [button, index] of [["Move down", 2], ["Move up", 0]]) {
    const editor = rows()[1].children[1];
    editor.open = true;
    editor.events.toggle();
    await editor.children.find(node => node.textContent === button).events.click();
    assert.deepEqual(edits.pop(), { op: "move", node: { kind: "folder", id: "f1" }, parent: "", index });
  }
  readonly = true;
  await get.poll();
  assert.equal(rows()[0].firstChild.draggable, false);
  drag(rows()[0].firstChild);
  await drop(rows()[2].firstChild, 0);
  assert.deepEqual(edits, []);
});

test("command bar searches local sources, keeps keyboard selection and restores the address draft", async () => {
  const calls = [];
  let releaseHistory;
  let current = { ...hostState(0, false, ["https://origin.test/", "https://open.test/"]), active_space: 1,
    spaces: [{id: 1, name: "First"}, {id: 2, name: "Work"}, {id: 3, name: "Private", private: true}] };
  current.navigation[1].title = "Needle open tab";
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "palette_open") return { state: current, tabs: [
      {space: 2, tab: 0, url: "https://other.test/", title: "Needle in another space"},
      {space: 3, tab: 0, url: "https://secret.test/", title: "Needle secret"}] };
    if (action === "palette_close") return false;
    if (action === "favorites") return {items: [{url: "https://saved.test/", title: "<b>Needle favorite</b>"}, {url: "https://open.test/", title: "Needle duplicate"}]};
    if (action === "history") {
      if (payload.query === "needle") return new Promise(resolve => { releaseHistory = resolve; });
      return [];
    }
    if (action === "switch_space") current = { ...current, ...hostState(0, false, ["https://other.test/"]), active_space: payload.space };
    return current;
  });
  await tick();
  const input = get("#palette-input"), list = get("#palette-list"), address = get("#address");
  const labels = () => list.children.map(option => option.firstChild.textContent);
  const key = key => input.events.keydown({ key, preventDefault() {} });
  address.value = "unsent address draft";
  address.events.input();
  address.focus();
  await get("document").events["ownbrowse-shortcut"]({detail:{action:"palette-address", page:false}});
  assert.equal(get("#palette").open, true);
  assert.equal(input.value, "https://origin.test/");
  assert.equal(input.selected, true);
  input.value = "needle";
  const pending = input.events.input();
  await key("ArrowDown");
  const selected = () => list.children.find(option => option.attrs["aria-selected"] === "true");
  assert.equal(selected().firstChild.textContent, "Needle open tab");
  releaseHistory([{url:"https://old.test/",title:"Needle history"}, {url:"https://saved.test/",title:"Needle duplicate"}]);
  await pending;
  assert.equal(selected().firstChild.textContent, "Needle open tab");
  assert.deepEqual(labels(), ["needle", "Needle open tab", "Needle in another space", "<b>Needle favorite</b>", "Needle history"]);
  assert.equal(input.attrs["aria-activedescendant"], selected().id);
  await get("#palette").events.cancel({preventDefault() {}});
  assert.equal(get("#palette").open, false);
  assert.equal(address.value, "unsent address draft");
  assert.equal(address.focused, true);
  assert.deepEqual(calls.at(-1), ["palette_close", {restore:true}]);
  await get("#palette-button").events.click();
  input.value = "another space";
  await input.events.input();
  await key("ArrowDown");
  await key("Enter");
  assert.deepEqual(calls.slice(-2), [["switch_space", {space:2}], ["select", {tab:0}]]);
});

test("command bar discards results on context change and does not query normal libraries from private tabs", async () => {
  const calls = [];
  let finish;
  let current = { ...hostState(0, false, ["https://public.test/"]), active_space: 1 };
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "palette_open") return {state: current, tabs: [{space:1,tab:0,url:"https://public.test/",title:"Public"}]};
    if (action === "palette_close") return false;
    if (action === "history") return new Promise(resolve => { finish = resolve; });
    if (action === "favorites") return {items:[{url:"https://saved.test/",title:"Private search should not see this"}]};
    return current;
  });
  await tick();
  const input = get("#palette-input");
  await get("document").events["ownbrowse-palette-new"]();
  current = { ...hostState(0, false, ["https://private.test/", "https://hidden.test/"]), active_space: 2, private_tabs: [true,false] };
  await get.poll();
  assert.equal(get("#palette").open, false);
  assert.equal(input.value, "");
  const before = calls.length;
  await get("document").events["ownbrowse-palette-new"]();
  input.value = "test";
  await input.events.input();
  finish([{url:"https://history.test/",title:"late public record"}]);
  await tick();
  const labels = get("#palette-list").children.map(o => o.firstChild.textContent);
  assert.deepEqual(labels, ["test"]);
  assert.deepEqual(calls.slice(before), [["palette_open", {from_page:true}]]);
  await get("#palette").events.cancel({ preventDefault() {} });
});

test("only an explicit palette selection navigates or creates a tab; host refusal cannot redirect the existing tab", async () => {
  const calls = [];
  let current = hostState(0, false, ["https://initial.test/"]), refuse = true;
  const get = launch(async (action, payload) => {
    calls.push([action, { ...payload }]);
    if (action === "palette_open") return {state: current, tabs: []};
    if (action === "favorites" || action === "history") return [];
    if (action === "new_tab") {
      if (refuse) throw Error("limit");
      current = hostState(1, false, ["https://initial.test/", ""]);
    }
    return current;
  });
  await tick();
  const input = get("#palette-input");
  const type = async value => { input.value = value; await input.events.input(); };
  const enter = () => input.events.keydown({key:"Enter",preventDefault() {}});
  await get("document").events["ownbrowse-palette-new"]();
  await type("javascript:void(0)");
  assert.equal(get("#palette-list").children.length, 0);
  await enter();
  await type("https://fixture.test/");
  assert.equal(calls.some(([action]) => ["new_tab","navigate","search"].includes(action)), false);
  await enter();
  assert.equal(calls.at(-1)[0], "new_tab");
  assert.equal(calls.some(([action]) => action === "navigate"), false);
  refuse = false;
  await get("document").events["ownbrowse-palette-new"]();
  await type("my search");
  await enter();
  assert.deepEqual(calls.slice(-2), [["new_tab", {}], ["search", {query:"my search"}]]);
});

test("factory welcome opens guides, import controls and settings locally; issue drafts require consent", async () => {
  const calls = [];
  const body = "Ownbrowse version: 0.1.0\nOS: test 1.2\nArchitecture: fixture";
  let current = hostState(0, false, [null]);
  const get = launch(async (action, payload) => {
    calls.push([action, payload]);
    if (action === "preview_issue") return payload.improvement ? "Request type: Improvement\n\nWhat is your current workaround?" : body;
    if (action === "new_tab") current = hostState(1, false, [null, null]);
    if (action === "navigate") current = hostState(1, false, [null, payload.url]);
    if (action === "favorites") return null;
    return current;
  });
  await tick();
  assert.equal(get("#pane-first h1").textContent, "Welcome to Ownbrowse");
  assert.equal(get("#welcome-actions").hidden, false);
  await get("#welcome-import").click();
  assert.equal(get("#favorite-manage").open, true);
  assert.equal(get("#import-favorites").focused, true);
  get("#welcome-settings").click();
  assert.equal(get("#settings-panel").hidden, false);
  get("#welcome-guides").click();
  assert.equal(get("#help-center").open, true);
  await get("#help-problem").click();
  assert.equal(get("#issue-body").textContent, body);
  assert.equal(get("#issue-cancel").focused, true);
  get("#issue-cancel").click();
  await get("#issue-open").click();
  assert.equal(calls.some(([a]) => ["open_issue","new_tab","navigate"].includes(a)), false);
  await get("#help-improvement").click();
  const reviewed = get("#issue-body").textContent;
  assert.match(reviewed, /current workaround/);
  assert.doesNotMatch(reviewed, /Architecture|OS:/);
  await get("#issue-open").click();
  assert.equal(calls.at(-1)[0], "open_issue");
  assert.deepEqual({ ...calls.at(-1)[1] }, { body: reviewed });
});

test("agent questions and cloning require explicit responses and retain the original request", async () => {
  const calls = [], replies = new Map();
  let id = 0;
  const get = launch(async () => hostState(0, false, [""]), undefined, undefined, undefined, undefined, undefined, async (action, payload) => {
    if (action === "agent_available") return true;
    if (action === "agent_take") return replies.get(payload.id) ?? null;
    calls.push([action, JSON.parse(JSON.stringify(payload))]);
    return ++id;
  });
  const finish = async result => { replies.set(id, {ok: true, result}); await get.poll(); };
  const submit = form => get(form).events.submit({preventDefault() {}});
  await tick();
  await get("#agent").click();
  await finish({approved: true});
  get("#agent-text").value = "fixture task";
  await submit("#agent-form");
  await finish({question: "<Which color?>"});
  assert.equal(get("#agent-answer").focused, true);
  assert.equal(get("#agent-prompt").textContent, "<Which color?>");
  get("#agent-answer").value = "  ";
  await submit("#agent-continuation");
  assert.equal(calls.length, 2);
  get("#agent-text").value = "unsubmitted edit";
  get("#agent-answer").value = "plum";
  await submit("#agent-continuation");
  const payload = {text:"fixture task", followUps:[{question:"<Which color?>", answer:"plum"}]};
  assert.deepEqual(calls.at(-1), ["agent_ask", payload]);
  await finish({needsClone: "Change layout"});
  assert.equal(get("#agent-dismiss").focused, true);
  assert.equal(calls.length, 3);
  await submit("#agent-continuation");
  assert.deepEqual(calls.at(-1), ["agent_ask", {...payload, cloneFirst:true}]);
  await finish({output: "Done", canUndo:true, id:"1234567890123"});
  assert.equal(get("#agent-continuation").hidden, true);
  assert.equal(get("#agent-undo").disabled, false);
  await submit("#agent-form");
  await finish({needsClone: "Copy?"});
  await get("#agent-dismiss").click();
  assert.equal(get("#agent-continuation").hidden, true);
  assert.equal(calls.length, 5);
});

test("Arc sidebar peek, persistent toggle, drag groups and keyboard tab order", async () => {
  let current = hostState(1, true, ["https://a.test", "https://b.test", "https://c.test"]);
  current.navigation.forEach((page, i) => page.id = 10 + i);
  current.pinned_tabs[0] = true;
  const calls = [];
  const get = launch(async (action, payload) => {
    calls.push([action, {...payload}]);
    if (action === "set_sidebar") return true;
    if (action === "favorites") return {items:[], folders:[]};
    return current;
  }, undefined, undefined, async () => ({theme:"dark",tab_layout:"arc",language:"en",search:"https://search.test/%s",sidebar_collapsed:true}));
  await tick();
  const sidebar = get("#tabs-sidebar"), toggle = get("#sidebar-toggle"), edge = get("#sidebar-edge");
  assert.equal(toggle.hidden, false);
  assert.equal(sidebar.dataset.display, "collapsed");
  edge.events.pointerenter();
  assert.equal(sidebar.dataset.display, "peek");
  sidebar.events.pointerleave();
  assert.equal(sidebar.dataset.display, "collapsed");
  await toggle.click();
  assert.deepEqual(calls.at(-1), ["set_sidebar", {collapsed:false}]);
  assert.equal(sidebar.dataset.display, "open");
  const btn = get("#tabs").children[0], pin = get("#pinned-tabs").children[0];
  const event = {dataTransfer:{setData() {}}, preventDefault() {}, stopPropagation() {}};
  pin.events.drop(event);
  assert.ok(!calls.some(([action]) => action === "reorder_tab"));
  btn.events.dragstart(event);
  await pin.events.drop(event);
  assert.deepEqual(calls.at(-1), ["reorder_tab", {id:11, before:10, pinned:true}]);
  await btn.events.keydown({...event, key:"ArrowDown", altKey:true});
  assert.deepEqual(calls.at(-1), ["reorder_tab", {id:11, before:null, pinned:false}]);
  current = {...current, active_space:2, private_tabs:[true,true,true], pinned_tabs:[false,false,false]};
  await get.poll();
  const saved = calls.filter(([action]) => action === "set_sidebar").length;
  await toggle.click();
  assert.equal(sidebar.dataset.display, "collapsed");
  assert.equal(calls.filter(([action]) => action === "set_sidebar").length, saved);
});

test("Welcome migration requires a profile choice, previews all categories and applies only checked data", async () => {
  const calls = [];
  const state = hostState(0,false,[null]);
  const get = launch(async (action,payload) => {
    calls.push([action,{...payload}]);
    if (action === "favorites") return null;
    if (action === "discover_import_profiles") return [{id:"r-0",name:"Chromium"},{id:"r-1",name:"Ownbrowse 0.2.22",ownbrowse:true}];
    if (action === "import_favorites_status") return {count:1,folderCount:1,sample:[["Saved","saved.test"]],
      historyCount:1,historySample:[["History entry","history.test"]],arc:{preferences:{theme:"dark"},spaces:[{name:"Work",tabs:[{sample:["Pin","pin.test"],pinned:true}]}]},
      legacy:{notes:["20261207-123456-note.md"],keys:["Alt+H → history-page"]}};
    if (action === "apply_browser_import" && payload.category === "bookmarks") return {format:"ownbrowse-cef-favorites-v1",folders:[],items:[]};
    return state;
  });
  await tick();
  await get("#welcome-restore").click();
  assert.equal(get("#import-profile").children.length,2);
  assert.equal(get("#import-read").disabled,true);
  assert.equal(calls.some(([a])=>a==="read_import_profile"),false);
  get("#import-profile").value="r-1";
  get("#import-profile").events.change();
  await get("#import-read").click();
  assert.match(get("#import-detail").textContent,/Work.*Pin.*pin.test/);
  assert.match(get("#import-detail").textContent,/20261207-123456-note.md/);
  assert.match(get("#import-detail").textContent,/Sign in/);
  assert.equal(calls.some(([a])=>a==="apply_browser_import"),false);
  for(const k of ["preferences","keys","notes","history"]) get("#import-"+k).checked=false;
  await get("#import-confirm").click();
  assert.deepEqual(calls.filter(([a])=>a==="apply_browser_import").map(([,p])=>p.category),["spaces","bookmarks"]);
  assert.ok(!calls.some(([a])=>a==="navigate" || a==="open_issue"));
});

test("note search replies and a late open cannot reveal normal notes after entering private mode", async () => {
  let current = hostState(0, false, [null]);
  let finishList, finishOpen;
  const row = {name:"20261208-010203.md", title:"<b>literal</b>"};
  const get = launch(async (action, payload) => {
    if (action === "notes_list") {
      if (payload.query === "slow") return new Promise(resolve => { finishList = resolve; });
      return [row];
    }
    if (action === "note") return new Promise(resolve => { finishOpen = resolve; });
    return current;
  });
  await tick();
  get("#note-text").value = "";
  get("#all-notes").open = true;
  await get("#all-notes").events.toggle();
  const [button] = get("#all-notes-list").children;
  assert.equal(button.textContent, row.title);
  assert.equal(get("#note-page").disabled, true);
  const opening = button.events.click();
  get("#note-query").value = "slow";
  const searching = get("#note-search").events.submit({preventDefault() {}});
  current = {...current, private_tabs:[true]};
  await get.poll();
  finishList([row]);
  finishOpen({...row, text:"normal note", revision:"old"});
  await Promise.all([opening, searching]);
  assert.equal(get("#all-notes").hidden, true);
  assert.equal(get("#note-text").value, "");
  assert.equal(get("#note-query").value, "");
  assert.deepEqual(get("#all-notes-list").children, []);
});

test("a normal blank tab can create a general Markdown note with a localized date and safe slug", async () => {
  let created;
  const get = launch(async (action, payload) => {
    if (action === "create_note") {
      created = {...payload};
      return {...payload, revision:"saved"};
    }
    return hostState(0, false, [null]);
  }, undefined, undefined, undefined, "pt-BR");
  await tick();
  get("#note-text").value = "Ideia: café & açúcar!";
  get("#note-text").events.input();
  assert.equal(get("#note-page").disabled, true);
  await get("#note-save").events.click();
  assert.match(created.name, /^\d{8}-\d{6}-ideia-cafe-acucar\.md$/);
  assert.equal(created.text, "Ideia: café & açúcar!");
  assert.equal(created.url, undefined);
  assert.equal(created.portuguese, true);
});

test("split and Retry target stable IDs and display the failing pane's address", async () => {
  const calls = [];
  let current = hostState(2, false, ["https://one.test/", "", "https://three.test/"]);
  current.navigation.forEach((n,i) => { n.id = 41 + i; });
  const get = launch(async (action, payload) => {
    calls.push([action, {...payload}]);
    if (action === "split") {
      current = {...current, split:true, pair:[2,0]};
      current.navigation[0].failure = "load";
    }
    return current;
  });
  await tick();
  get("#split").click();
  const picker = get("#split-partner");
  assert.equal(picker.hidden, false);
  picker.value = "41";
  await picker.events.change();
  assert.deepEqual(calls.at(-1), ["split", {enabled:true, other:41}]);
  assert.equal(get("#pane-first").hidden, true);
  assert.equal(get("#pane-second").hidden, false);
  assert.equal(get("#pane-second p").textContent, "https://one.test/");
  await get("#retry-second").click();
  assert.deepEqual(calls.at(-1), ["retry", {id:41}]);
});

test("daily checks honor opt-out and private tabs; the banner separates download, dismissal and opening", async () => {
  for (const enabled of [false, true]) {
    const calls = [];
    let mode, current = { ...hostState(0, false, [""]), private_tabs:[true] };
    const get = launch(async (action, payload) => {
      if (!action.startsWith("update_")) return current;
      calls.push([action,{...payload}]);
      if (action === "update_poll") return mode === "update_check" ? {version:"1.0.0",banner:true}
        : mode === "update_download" ? {file:"Ownbrowse.dmg",canOpen:true} : {opened:true};
      mode = action;
      return true;
    }, undefined, undefined, async () => ({theme:"dark", tab_layout:"arc", language:"en",
      search:"https://example.test/?q=%s", check_updates:enabled}));
    await tick();
    get.advance(24*3600_000);
    await get.poll();
    assert.equal(calls.length,0);
    current = {...current, private_tabs:[false]};
    await get.poll(); await tick();
    assert.equal(calls.some(([action,p]) => action === "update_check" && p.automatic), enabled);
    if (!enabled) await get("#update-check").click();
    assert.equal(get("#update-banner").hidden,false);
    assert.ok(!calls.some(([action]) => action === "update_download"));
    await get("#update-dismiss").click();
    assert.equal(get("#update-banner").hidden,true);
    await get("#update-download").click();
    assert.ok(!calls.some(([action]) => action === "update_open"));
    assert.equal(get("#update-open").hidden,false);
    await get("#update-open").click();
    assert.ok(calls.some(([action]) => action === "update_open"));
    current = {...current, private_tabs:[true]};
    await get.poll();
    const count = calls.length;
    await get("#update-check").click();
    await get("#update-open").click();
    assert.equal(calls.length,count);
    assert.ok(get("#update-settings").hidden);
  }
});

test("site style review sends the displayed fingerprint and current origin before revocation", async () => {
  const url = "https://fixture.test/one";
  let approved = false, current = url;
  const calls = [];
  const get = launch(async (action, payload) => {
    if (action === "state") return hostState(0, false, [current]);
    calls.push([action, payload]);
    if (action === "approve_proposal") approved = true;
    if (action === "revoke_reviewed_boost") approved = false;
    if (action === "boost_review") return {
      origin:new URL(current).origin, available:[{name:"Reading", sites:["fixture.test"], css:"article { color: teal }", stamp:"reviewed"}],
      approved:approved ? [{name:"Reading", active:true}] : [], automatic:false,
    };
    return true;
  });
  await tick();
  await get("#boost-review").events.click();
  const rows = get("#boost-proposals");
  assert.equal(rows.children.length, 1);
  assert.equal(rows.children[0].children[1].textContent, "article { color: teal }");
  await rows.children[0].children.at(-1).onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.find(([op]) => op === "approve_proposal")[1])), {stamp:"reviewed",url});
  assert.equal(rows.children.length, 2);
  await rows.children[1].children.at(-1).onclick();
  assert.equal(rows.children.length, 1);
  const stale = rows.children[0].children.at(-1);
  current = "https://elsewhere.test/";
  await get.poll();
  const count = calls.length;
  await stale.onclick();
  assert.equal(calls.length, count);
});

test("Git plugin review shows the source, approves only on click and cancels when leaving", async () => {
  const source = "https://example.test/team/repo.git";
  const plugin = { id: "theme", name: "Theme", version: "1.0.0", files: 2, bytes: 32, permissions: [], commands: [], panels: [] };
  const calls = [];
  let installed = false;
  let wrongOrigin = false;
  const get = launch(async (action, payload) => {
    if (action !== "plugin") return hostState(0, false, ["", ""]);
    calls.push({ ...payload });
    switch (payload.op) {
      case "git_fetch": if (wrongOrigin) throw new Error("Plugin origin changed"); break;
      case "review": return { plugin, git_origin: source, hash: "a".repeat(64) };
      case "approve": installed = true; break;
      case "revoke": installed = false; break;
      case "list": return installed ? [{ ...plugin, git_origin: source }] : [];
      case "themes": return [];
    }
    return null;
  });
  await tick();
  const submit = async () => {
    get("#plugin-git-url").value = source;
    get("#plugin-git-form").events.submit({ preventDefault() {} });
    await tick();
  };
  await submit();
  assert.deepEqual(calls, [{op:"git_fetch", url:source}, {op:"review"}]);
  assert.equal(get("#plugin-git-url").value, "");
  assert.equal(get("#plugin-origin").textContent, source);
  assert.equal(get("#plugin-review").hidden, false);
  assert.equal(installed, false);
  await get("#plugin-approve").events.click();
  assert.ok(installed);
  assert.ok(calls.some(call => call.op === "approve" && call.hash === "a".repeat(64) && call.git_origin === source));

  const [, , update, revoke] = get("#plugin-installed").children[0].children;
  update.events.click();
  await tick();
  assert.deepEqual(calls.slice(-2), [{op:"git_update", id:"theme"}, {op:"review"}]);
  get("#plugins").open = false;
  get("#plugins").events.toggle();
  await tick();
  assert.equal(calls.at(-1).op, "cancel");
  assert.equal(get("#plugin-review").hidden, true);
  assert.equal(calls.filter(call => call.op === "approve").length, 1);

  wrongOrigin = true;
  await submit();
  assert.equal(get("#plugin-status").textContent, "Plugin origin changed");
  assert.equal(get("#plugin-review").hidden, true);
  revoke.events.click();
  await tick();
  assert.ok(calls.some(call => call.op === "revoke" && call.id === "theme"));
  assert.deepEqual(get("#plugin-installed").children, []);
});

test("command bar keeps a pressed result mounted when history arrives", async () => {
  const calls = [];
  const replies = [];
  let current = hostState(0, false, ["https://initial.test/"]);
  const get = launch(async (action, payload) => {
    calls.push([action, {...payload}]);
    if (action === "palette_open") return {state:current,tabs:[]};
    if (action === "history") return new Promise(resolve => replies.push(resolve));
    if (action === "new_tab") current = hostState(1,false,["https://initial.test/",""]);
    return current;
  });
  await tick();
  await get("document").events["ownbrowse-palette-new"]();
  const input = get("#palette-input"), list = get("#palette-list");
  input.value = "fixture search";
  const pending = input.events.input();
  const row = list.children[0];
  row.events.pointerdown?.({button:0});
  replies.at(-1)([{url:"https://history.test/",title:"fixture search"}]);
  await pending;
  assert.equal(list.children[0], row);
  await row.events.click();
  assert.deepEqual(calls.slice(-2), [["new_tab",{}],["search",{query:"fixture search"}]]);
});
