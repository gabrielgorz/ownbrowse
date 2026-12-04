const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const createImporter = require("../src/main/importhost.js");

test("structured Arc preview is ordered, excludes secrets and can be cancelled", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-arc-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "arc.json");
  const input = JSON.stringify({
    format: "ownbrowse-arc-v1",
    spaces: [{ name: "Work", tabs: [
      { url: "https://two.test", pinned: true }, { url: "https://one.test", pinned: true },
      { url: "https://open.test", pinned: false }, { url: "file:///secret" },
    ] }, { name: "Personal", tabs: [] }],
    favorites: [{ url: "https://favorite.test" }],
    preferences: { theme: "light", spellcheck: false, session_per_space: false },
    passwords: ["SYNTHETIC_SECRET"], cookies: ["SYNTHETIC_SECRET"], tokens: ["SYNTHETIC_SECRET"],
  });
  fs.writeFileSync(file, input);
  const imp = createImporter({ TEST_MODE: true });
  const preview = imp.readIt({ file });
  assert.equal(preview.bookmarks.n, 1);
  assert.deepEqual(preview.arc.spaces.map(x => x.name), ["Work", "Personal"]);
  assert.deepEqual(preview.arc.spaces[0].tabs.map(x => x.pinned), [true, true, false]);
  assert.deepEqual(preview.arc.preferences, { theme: "light", spellcheck: false });
  assert.match(preview.warnings.join(" "), /passwords.*cookies.*tokens/i);
  assert.doesNotMatch(JSON.stringify(preview), /SYNTHETIC_SECRET|file:\/\/\/secret/);
  imp.discard(preview.id);
  assert.equal(imp.consume(preview.id), null);
  assert.equal(fs.readFileSync(file, "utf8"), input);
  const payload = imp.consume(imp.readIt({ file }).id);
  assert.deepEqual(payload.arc.spaces[0].tabs.map(x => x.url), ["https://two.test", "https://one.test", "https://open.test"]);
  fs.writeFileSync(file, '{"format":"ownbrowse-arc-v1","spaces":false}');
  assert.throws(() => imp.readIt({ file }), /invalid/i);
});

test("Arc import: saved state reopens with local spaces and ordered imported tabs", () => {
  const { appendArcSpaces } = require("../src/main/importer.js");
  const { cleanState, STATE_VERSION } = require("../src/main/url.js");
  const colors = ["#123456"];
  const local = cleanState({ version: STATE_VERSION, activeSpace: 2, spaces: [
    { id: 2, name: "Local", color: colors[0], tabs: [{ url: "https://local.test", active: true }] },
  ] });
  const imported = [{ name: "Work", tabs: [
    { url: "https://p2.test", pinned: true }, { url: "https://t2.test" },
    { url: "https://p1.test", pinned: true }, { url: "https://t1.test" },
  ] }, { name: "Personal", tabs: [] }];
  const reopened = cleanState(JSON.parse(JSON.stringify(appendArcSpaces(local, imported, 4, colors, true))));
  assert.equal(reopened.activeSpace, 2);
  assert.deepEqual(reopened.spaces.map(s => [s.id, s.name]), [[2, "Local"], [5, "Work"], [6, "Personal"]]);
  assert.deepEqual(reopened.spaces[0], local.spaces[0]);
  assert.deepEqual(reopened.spaces[1].pinnedTabs.map(t => t.url), ["https://p2.test", "https://p1.test"]);
  assert.deepEqual(reopened.spaces[1].tabs.map(t => t.url), ["https://t2.test", "https://t1.test"]);
  assert.throws(() => appendArcSpaces(local, imported, 4, colors, false), /restoration/);
  assert.throws(() => appendArcSpaces({ ...local, spaces: Array(19).fill(local.spaces[0]) }, imported, 20, colors, true), /room/);
});
