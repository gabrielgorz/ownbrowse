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
  assert.match(html, /<button id="favorites"[^>]*aria-controls="favorites-panel"/);
  assert.match(html, /<aside id="favorites-panel"[^>]*hidden>[\s\S]*?<\/aside>\s*<main\b/);
});

const vm = require("node:vm");
const tick = () => new Promise(setImmediate);

function launch(request, ResizeObserver) {
  const elements = new Map();
  function get(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        attrs: {}, events: {}, dataset: {}, hidden: ["#favorites-panel", "#sessions-panel"].includes(selector),
        get firstChild() { return this.children?.[0]; },
        replaceChildren(...children) { this.children = children; },
        setAttribute(key, value) { this.attrs[key] = String(value); },
        removeAttribute(key) { delete this.attrs[key]; },
        addEventListener(event, handle) { this.events[event] = handle; },
        focus() { this.focused = true; },
      });
    }
    return elements.get(selector);
  }
  function createElement(tag) {
    return {
      tag, children: [], events: {},
      get firstChild() { return this.children[0]; },
      addEventListener(event, handle) { this.events[event] = handle; },
      append(...children) { this.children.push(...children); },
    };
  }
  const document = { querySelector: get, querySelectorAll: () => [], createElement };
  vm.runInNewContext(readFileSync(`${__dirname}/shell.js`, "utf8"), {
    window: { ownbrowse: request && { request } }, document, URL, ResizeObserver,
    navigator: { language: "en" },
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
    return { tab: 0, split: false, urls: ["", ""] };
  });
  await tick();
  await get("#sessions").events.click();
  assert.deepEqual(calls.map(([action]) => action), ["state", "sessions"]);
  const [details] = get("#sessions-content").children;
  assert.equal(details.open, true);
  assert.equal(details.children[0].textContent, "Work");
  assert.equal(details.children[1].textContent, "Pinned tabs");
  await details.children[2].events.click();
  assert.deepEqual(calls.at(-1), ["navigate", { url: "https://example.test/" }]);
});

test("reports the shell content rectangle without repainting navigation", async () => {
  const calls = [];
  let resized;
  const get = launch(async (action, payload) => {
    calls.push([action, payload && { ...payload }]);
    if (action === "favorites") return null;
    return { tab: 0, split: false, urls: [null, null] };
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
      ? { tab: 1, split: false, urls: ["", "https://other.test/"] }
      : { tab: 0, split: false, urls: [payload.url ?? "", ""] };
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
  address.value = "  https://fixture.test  ";
  submit();
  await tick();
  assert.deepEqual(calls.at(-1), ["navigate", '{"url":"https://fixture.test/"}']);
  assert.equal(get("#pane-first").hidden, true);
  get("#second").events.click();
  await tick();
  assert.deepEqual(calls.at(-1), ["select", '{"tab":1}']);
  assert.equal(get("#second").attrs["aria-pressed"], "true");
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
    return { tab: 0, split: false, urls: [null, null] };
  });
  await tick();
  assert.equal(get("#pane-first").hidden, false);
  assert.equal(get("#pane-second").hidden, true);
  get("#split").events.click();
  get("#second").events.click();
  assert.deepEqual(calls, ["state", "split"]);
  assert.equal(get("#split").attrs["aria-pressed"], "false");
  finishSplit({ tab: 0, split: true, urls: [null, null] });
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
    return { tab: 0, split: false, urls: [payload.url ?? null, null] };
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
  assert.deepEqual(entries.map(node => node.textContent ?? node.children[0].textContent),
    [title, "Folder", "Last"]);
  assert.equal(entries[0].tag, "button");
  const nested = entries[1].children[1].children[0].children[0];
  assert.equal(nested.tag, "details");
  assert.equal(nested.children[0].textContent, "Nested");
  await nested.children[1].children[0].children[0].events.click();
  assert.deepEqual(calls.at(-1), ["navigate", { url: "https://child.test/" }]);
  panel.events.keydown({ key: "Escape", preventDefault() {} });
  assert.equal(panel.hidden, true);
  assert.equal(toggle.attrs["aria-expanded"], "false");
  assert.equal(toggle.focused, true);
});

test("favorites reports a missing snapshot without changing the address draft", async () => {
  const get = launch(async action => action === "favorites" ? null
    : { tab: 0, split: false, urls: [null, null] });
  await tick();
  get("#address").value = "draft";
  await get("#favorites").events.click();
  assert.match(get("#favorites-status").textContent ?? "", /no imported favorites/i);
  assert.equal(get("#address").value, "draft");
});
