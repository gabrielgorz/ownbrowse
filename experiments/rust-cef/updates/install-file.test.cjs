const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, readdir, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { saveVerified } = require("./install-file.cjs");

test("publishes the complete installer once and cleans temporary files on conflict", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ownbrowse-update-test-"));
  try {
    await assert.rejects(saveVerified(dir, "../installer", Buffer.from("escape")));
    await saveVerified(dir, "installer", Buffer.from("first"));
    await assert.rejects(saveVerified(dir, "installer", Buffer.from("second")), { code: "EEXIST" });
    assert.equal(await readFile(path.join(dir, "installer"), "utf8"), "first");
    assert.deepEqual(await readdir(dir), ["installer"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
