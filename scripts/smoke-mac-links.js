// Build: npm run package -- --mac --config.appId=dev.ownbrowse.linksmoke.$(uuidgen)
// Run: node scripts/smoke-mac-links.js dist/mac-arm64/Ownbrowse.app
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

async function smoke() {
  assert.equal(process.platform, "darwin");
  const bundle = fs.realpathSync(process.argv[2]);
  const plist = JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", path.join(bundle, "Contents/Info.plist")]));
  assert.match(plist.CFBundleIdentifier, /^dev\.ownbrowse\.linksmoke\.[0-9a-f-]{36}$/i, "Use a disposable bundle ID");
  assert.deepEqual(plist.CFBundleURLTypes.flatMap(t => t.CFBundleURLSchemes).sort(), ["http", "https"]);
  const handlers = () => JSON.parse(execFileSync("osascript", ["-l", "JavaScript", "-e", `
    ObjC.import("AppKit");
    const workspace = $.NSWorkspace.sharedWorkspace;
    JSON.stringify(["http", "https"].map(scheme => {
      const url = $.NSURL.URLWithString(scheme + "://example.test");
      return {
        current: ObjC.unwrap(workspace.URLForApplicationToOpenURL(url).path),
        candidates: ObjC.deepUnwrap(workspace.URLsForApplicationsToOpenURL(url).valueForKey("path"))
      };
    }));
  `], { timeout: 5000 }));
  const defaults = handlers().map(h => h.current);
  const executable = path.join(bundle, "Contents/MacOS", plist.CFBundleExecutable);
  const pids = () => execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n")
    .map(line => line.trim().match(/^(\d+)\s+(.*)$/)).filter(m => m && (m[2] === executable || m[2].startsWith(executable + " "))).map(m => Number(m[1]));
  assert.deepEqual(pids(), [], "Do not reuse a running smoke instance");

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ownbrowse-mac-links-"));
  const config = path.join(temp, "config"), data = path.join(temp, "data");
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(200, { "Content-Type": "text/html" }).end("<title>Fixture</title>");
  });
  const open = (url, args = []) => execFileSync("open", ["-a", bundle, "-u", url, ...args], { timeout: 10000 });
  const until = async (label, probe) => {
    const end = Date.now() + 15000;
    let result;
    do { if ((result = await probe())) return result; await delay(100); } while (Date.now() < end);
    assert.fail(label);
  };
  const targets = async () => {
    const port = fs.readFileSync(path.join(data, "DevToolsActivePort"), "utf8").split("\n")[0];
    try { return await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json(); }
    catch { return []; }
  };
  const evaluate = async (target, expression) => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    try {
      const response = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("CDP timed out")), 2000);
        socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
        socket.onmessage = ({ data }) => {
          const reply = JSON.parse(data);
          if (reply.id === 1) { clearTimeout(timer); resolve(reply); }
        };
        socket.onerror = () => { clearTimeout(timer); reject(new Error("CDP connection failed")); };
      });
      assert.ok(response.result && !response.result.exceptionDetails, JSON.stringify(response));
      return response.result.result.value;
    } finally { socket.close(); }
  };

  try {
    fs.mkdirSync(config);
    fs.mkdirSync(data);
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ home: base + "/home", check_updates: false, password_manager: false }));
    const env = { HOME: temp, CFFIXED_USER_HOME: temp, OWNBROWSE_HOME: config, OWNBROWSE_DATA: data };
    open(base + "/cold", [...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]), "--args",
      "--remote-debugging-port=0", "--disable-background-networking", "--use-mock-keychain"]);
    await until("CDP did not start", () => fs.existsSync(path.join(data, "DevToolsActivePort")));
    const pages = async () => (await targets()).filter(t => t.type === "page");
    const cold = await until("Cold URL did not load", async () => (await pages()).find(t => t.url === base + "/cold" && t.title === "Fixture"));
    const shell = (await pages()).find(t => t.url.startsWith("file:") && t.url.endsWith("/src/shell/index.html"));
    assert.ok(shell, "Missing shell");
    const initialPids = pids();
    assert.equal(initialPids.length, 1);

    await evaluate(shell, "window.nav.newPrivateSpace()");
    await until("Private space did not open", () => evaluate(shell, "!!document.querySelector('.private-badge')"));
    open(base + "/warm");
    const warm = await until("Warm URL did not load", async () => (await pages()).find(t => t.url === base + "/warm" && t.title === "Fixture"));
    await until("Warm page did not get focus", () => evaluate(warm, "document.hasFocus()"));
    assert.deepEqual(pids(), initialPids);
    assert.ok((await pages()).some(t => t.id === cold.id));
    assert.ok((await pages()).some(t => t.id === shell.id));
    assert.equal(await evaluate(shell, "!!document.querySelector('.private-badge')"), false);

    const overlong = base + "/" + "x".repeat(8192);
    open(overlong);
    // Send a valid event next, to check the app still handles links after the rejected one.
    open(base + "/after");
    await until("Next URL did not load", async () => (await pages()).some(t => t.url === base + "/after" && t.title === "Fixture"));
    assert.ok(!(await pages()).some(t => t.url === overlong));
    assert.ok(!requests.includes("/home"), "A cold link should not navigate to the home page first");
    assert.equal((await pages()).filter(t => t.url === base + "/warm").length, 1);
    const registered = handlers();
    assert.ok(registered.every(h => h.candidates.includes(bundle)), "Launch Services did not register both schemes");
    assert.deepEqual(registered.map(h => h.current), defaults);
    console.log("Packaged macOS HTTP(S) registration with unchanged defaults, cold/warm delivery, focus, private space fallback and overlong URL rejection verified.");
  } finally {
    server.close();
    for (const pid of pids()) {
      try { process.kill(pid, "SIGTERM"); } catch (e) { if (e.code !== "ESRCH") throw e; }
    }
    await until("Smoke instance did not exit", () => pids().length === 0);
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

smoke().catch(error => { console.error(error); process.exitCode = 1; });
