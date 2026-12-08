const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const readline = require("node:readline");
const bridge = path.join(__dirname, "bridge.cjs");

test("Node loads the core and Electron still registers its guarded handlers", () => {
  const create = require("../../../src/main/agenthost.js");
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
  create({ CONFIG: "/unused", DATA_DIR: "/unused", TEST_MODE: true, fromShell: e => e.allowed, ipcMain });
  assert.deepEqual([...handlers.keys()], ["agent-state", "agent-prepare", "agent-approve", "agent-ask", "agent-cancel", "agent-undo"]);
  assert.deepEqual(handlers.get("agent-state")({ allowed: false }), { ok: false });
});

test("closed stdio protocol, isolated approval, edit, undo and cancel", { timeout: 10000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cef-agent-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = path.join(root, "fake.cjs");
  fs.writeFileSync(fake, `
    let prompt = "";
    process.stdin.on("data", d => prompt += d);
    process.stdin.on("end", () => {
      if (prompt.includes("hold request")) return setInterval(() => {}, 1000);
      if (prompt.includes("fixture conversation")) {
        if (!prompt.includes("A: plum")) return console.log("QUESTION: Which color?");
        if (!require("node:fs").existsSync("interface/interface.json")) return console.log("NEEDS_CLONE: Restyle navigation");
      }
      require("node:fs").writeFileSync("style.css", "synthetic");
    });
  `);
  const env = { ...process.env, OWNBROWSE_HOME: path.join(root, "electron-config"), OWNBROWSE_DATA: path.join(root, "electron-data"), OWNBROWSE_FAKE_AGENT: fake };
  assert.notEqual(spawnSync(process.execPath, [bridge], { env }).status, 0);
  function start() {
    const child = spawn(process.execPath, [bridge, "--test", path.join(root, "cef")], { env, stdio: ["pipe", "pipe", "inherit"] });
    t.after(() => child.kill());
    const closed = once(child, "close");
    const replies = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = (op, fields = {}) => child.stdin.write(JSON.stringify({ id: ++id, op, ...fields }) + "\n");
    const read = async () => JSON.parse((await replies.next()).value);
    let id = 0;
    return { send, read, request: async (...args) => { send(...args); return read(); }, stop: async () => { child.stdin.end(); assert.deepEqual(await closed, [0, null]); } };
  }
  let client = start();
  assert.equal((await client.request("exec")).ok, false);
  assert.equal((await client.request("ask", { text: "edit", cwd: root })).ok, false);
  assert.equal((await client.request("ask", { text: "edit" })).result.needsApproval, true);
  const review = (await client.request("prepare")).result;
  assert.deepEqual((await client.request("prepare")).result, review);
  assert.equal((await client.request("approve", { token: "stale" })).ok, false);
  assert.equal((await client.request("approve", { token: review.token })).ok, true);
  assert.equal((await client.request("approve", { token: review.token })).ok, false);
  const edit = (await client.request("ask", { text: "edit" })).result;
  assert.deepEqual(edit.diff.added, ["style.css"]);
  assert.equal(fs.readFileSync(path.join(review.folder, "style.css"), "utf8"), "synthetic");
  await client.stop();
  client = start();
  assert.equal((await client.request("state")).result.approved, true);
  assert.equal((await client.request("undo", { change: edit.id })).result.keptAside, 1);
  assert.equal(fs.existsSync(path.join(review.folder, "style.css")), false);
  client.send("ask", { text: "hold request" });
  client.send("cancel");
  const cancelled = await client.read(), asked = await client.read();
  assert.deepEqual(cancelled, { id: 4, ok: true, result: true });
  assert.equal(asked.result.reason, "cancelled");
  const prompt = {text: "fixture conversation"};
  assert.equal((await client.request("ask", prompt)).result.question, "Which color?");
  prompt.followUps = [{question: "Which color?", answer: "plum"}];
  assert.equal((await client.request("ask", prompt)).result.needsClone, "Restyle navigation");
  assert.equal(fs.existsSync(path.join(review.folder, "interface")), false);
  const cloned = (await client.request("ask", {...prompt, cloneFirst: true})).result;
  for (const name of ["index.html", "style.css", "shell.js", "interface.json"]) {
    assert.equal(fs.readFileSync(path.join(review.folder, "interface", name), "utf8"),
      fs.readFileSync(path.join(__dirname, "../src/customize", name), "utf8"));
  }
  assert.ok(cloned.canUndo);
  await client.request("undo", {change: cloned.id});
  assert.equal(fs.existsSync(path.join(review.folder, "interface/interface.json")), false);
  assert.equal(fs.existsSync(path.join(review.folder, "style.css")), false);
  await client.stop();
  assert.equal(fs.existsSync(env.OWNBROWSE_HOME), false);
  assert.equal(fs.existsSync(env.OWNBROWSE_DATA), false);
});
