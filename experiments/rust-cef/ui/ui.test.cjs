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
});

const vm = require("node:vm");
const tick = () => new Promise(setImmediate);

function launch(request) {
  const elements = new Map();
  function get(selector) {
    if (!elements.has(selector)) {
      elements.set(selector, {
        attrs: {}, events: {}, dataset: {},
        setAttribute(key, value) { this.attrs[key] = String(value); },
        removeAttribute(key) { delete this.attrs[key]; },
        addEventListener(event, handle) { this.events[event] = handle; },
        focus() { this.focused = true; },
      });
    }
    return elements.get(selector);
  }
  const document = { querySelector: get, querySelectorAll: () => [] };
  vm.runInNewContext(readFileSync(`${__dirname}/shell.js`, "utf8"), {
    window: { ownbrowse: request && { request } }, document, URL, navigator: { language: "en" },
  });
  return get;
}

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
