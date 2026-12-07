const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { reviewLocal, acceptLocal } = require("./review.cjs");

test("review pins exact bytes and exposes only approved context capabilities", t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "ownbrowse-plugin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name, bytes) => fs.writeFileSync(path.join(dir, name), bytes);
  const manifest = {
    api: 0, id: "fixture", name: "Fixture", version: "1.0.0",
    permissions: ["commands", "tabs.read"], code: "command.js",
    commands: [{ id: "run", title: "Run" }],
  };
  const raw = JSON.stringify(manifest);
  const code = 'throw new Error("must not execute");';
  write("plugin.json", raw);
  write("command.js", code);
  write("extra.js", code);
  const review = reviewLocal(dir);
  assert.equal(review.manifest.id, "fixture");
  assert.match(review.hash, /^[0-9a-f]{64}$/);
  assert.throws(() => acceptLocal(dir, null), /approval/i);
  const approved = acceptLocal(dir, review);
  assert.equal(approved.allows("message"), true);
  assert.equal(approved.allows("tabs.active"), true);
  for (const name of ["tabs.open", "tabs.navigate", "constructor", "__proto__", "network"])
    assert.equal(approved.allows(name), false);
  assert.equal(approved.readAsset("command.js").toString(), code);
  for (const name of ["extra.js", "../command.js", "plugin.json"]) assert.equal(approved.readAsset(name), null);
  approved.readAsset("command.js").fill(0);
  assert.equal(approved.readAsset("command.js").toString(), code);

  write("extra.js", "changed");
  assert.throws(() => acceptLocal(dir, review), /changed/i);
  write("extra.js", code);
  write("plugin.json", raw + "\n");
  assert.throws(() => acceptLocal(dir, review), /changed/i);
  write("plugin.json", raw);
  fs.symlinkSync("extra.js", path.join(dir, "linked.js"));
  assert.throws(() => acceptLocal(dir, review), /symbolic link/i);
  fs.unlinkSync(path.join(dir, "linked.js"));

  write("plugin.json", JSON.stringify({ ...manifest, permissions: ["commands", "constructor"] }));
  assert.throws(() => reviewLocal(dir), /unknown permission/i);
  write("plugin.json", JSON.stringify({ ...manifest, code: "missing.js" }));
  assert.throws(() => reviewLocal(dir), /missing/i);
});
