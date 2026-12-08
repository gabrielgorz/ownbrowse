const { test } = require("node:test");
const assert = require("node:assert/strict");
const { makePack, verifyPack } = require("./cef-ui-pack.cjs");

test("the CEF shell pack binds the host and exact factory resources", () => {
  const files = {"index.html":"<html>", "shell.js":"// shell", "style.css":"/* style */", "customization.js":"// customization"};
  const hosts = {"darwin-arm64":"a".repeat(64)};
  const {manifest, bytes} = makePack("0.3.1", files, hosts);
  assert.deepEqual(verifyPack("0.3.1", manifest, bytes), files);
  assert.throws(() => verifyPack("0.3.2", manifest, bytes));
  assert.throws(() => verifyPack("0.3.1", {...manifest,runtime:"electron"}, bytes));
  assert.throws(() => verifyPack("0.3.1", manifest, Buffer.from("x".repeat(bytes.length))));
  assert.throws(() => makePack("0.3.1", {...files,"fixture.js":"// unexpected"}, hosts));
  assert.throws(() => makePack("0.3.1", files, {}));
});
