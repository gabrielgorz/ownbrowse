// Private stdio adapter for a trusted native caller, never a renderer API.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const createAgent = require("../../../src/main/agenthost.js");
const { AGENT_IDS } = require("../../../src/main/agent.js");
const { newKey, keyOk } = require("../../../src/main/seals.js");

function privateDir(dir) {
  try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== "EEXIST") throw e; }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
    throw new Error("Expected a private CEF directory");
  }
  return dir;
}

async function main() {
  const args = process.argv.slice(2);
  const TEST_MODE = args[0] === "--test";
  if (TEST_MODE) args.shift();
  const [root, preferred = "auto"] = args;
  if (args.length > 2 || !root || !path.isAbsolute(root) || path.resolve(root) === path.parse(root).root ||
      (preferred !== "auto" && !AGENT_IDS.includes(preferred))) {
    throw new Error("Usage: node bridge.cjs [--test] /absolute/cef-agent-root [provider]");
  }
  if (TEST_MODE && (preferred !== "auto" || !path.isAbsolute(process.env.OWNBROWSE_FAKE_AGENT || ""))) {
    throw new Error("Test mode requires an absolute fake agent path");
  }
  const absolute = path.resolve(root);
  const base = privateDir(path.join(fs.realpathSync(path.dirname(absolute)), path.basename(absolute)));
  const CONFIG = privateDir(path.join(base, TEST_MODE ? "cef-test-config" : "cef-config"));
  const DATA_DIR = privateDir(path.join(base, TEST_MODE ? "cef-test-data" : "cef-data"));
  const keyPath = path.join(DATA_DIR, "cef-agent-key");
  try { fs.writeFileSync(keyPath, newKey(), { flag: "wx", mode: 0o600 }); } catch (e) { if (e.code !== "EEXIST") throw e; }
  const keyStat = fs.lstatSync(keyPath);
  if (!keyStat.isFile() || keyStat.nlink !== 1 || keyStat.size !== 64 ||
      (process.getuid && (keyStat.uid !== process.getuid() || keyStat.mode & 0o077))) throw new Error("Invalid CEF agent key");
  const sealKey = fs.readFileSync(keyPath, "utf8");
  if (!keyOk(sealKey)) throw new Error("Invalid CEF agent key");

  function cloneInterface() {
    const target = path.join(CONFIG, "interface");
    const existing = fs.lstatSync(target, { throwIfNoEntry: false });
    if (existing?.isDirectory()) return;
    if (existing) throw new Error("Invalid interface folder");
    const staging = fs.mkdtempSync(path.join(CONFIG, ".clone-"));
    try {
      for (const name of ["index.html", "shell.js", "style.css", "interface.json"]) {
        fs.copyFileSync(path.join(__dirname, "../src/customize", name), path.join(staging, name));
      }
      fs.renameSync(staging, target);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  const agent = createAgent({ CONFIG, DATA_DIR, TEST_MODE, cloneInterface, key: () => sealKey, preferred: () => preferred });
  let pending;
  const ops = {
    state: () => agent.state(),
    prepare: () => {
      if (pending) return pending.review;
      const { id, ...command } = agent.prepare();
      const review = { ...command, token: randomUUID() };
      pending = { id, review };
      return review;
    },
    approve: ({ token }) => {
      if (!pending || token !== pending.review.token) throw new Error("Approval does not match the pending review");
      const { id } = pending;
      pending = undefined;
      agent.approve(id);
      return true;
    },
    ask: ({ text, followUps, cloneFirst }) => agent.askFor(text, { followUps, cloneFirst: cloneFirst === true }),
    cancel: () => agent.cancel(),
    undo: ({ change }) => agent.undo(change),
  };
  const fields = { state: [], prepare: [], approve: ["token"], ask: ["text", "followUps", "cloneFirst"], cancel: [], undo: ["change"] };
  const send = reply => process.stdout.write(JSON.stringify(reply) + "\n");
  async function handle(line) {
    let id = null;
    try {
      const req = JSON.parse(line);
      if (!req || !Number.isSafeInteger(req.id) || req.id < 1) throw new Error("Invalid request ID");
      id = req.id;
      if (typeof req.op !== "string" || !Object.hasOwn(ops, req.op) ||
          Object.keys(req).some(k => k !== "id" && k !== "op" && !fields[req.op].includes(k)) ||
          (req.op === "approve" && typeof req.token !== "string") ||
          (req.op === "ask" && (typeof req.text !== "string" || (Object.hasOwn(req, "cloneFirst") && typeof req.cloneFirst !== "boolean") || (Object.hasOwn(req, "followUps") &&
            (!Array.isArray(req.followUps) || req.followUps.length > 5 || req.followUps.some(f =>
              !f || Object.keys(f).length !== 2 || typeof f.question !== "string" || typeof f.answer !== "string"))))) ||
          (req.op === "undo" && typeof req.change !== "string")) throw new Error("Invalid operation or arguments");
      send({ id, ok: true, result: await ops[req.op](req) });
    } catch (e) { send({ id, ok: false, error: e.message }); }
  }

  process.stdin.setEncoding("utf8");
  const maxLine = 64 * 1024;
  let line = "", oversized = false;
  try {
    for await (const chunk of process.stdin) {
      const parts = chunk.split("\n");
      for (let i = 0; i < parts.length; i++) {
        if (!oversized) {
          if (line.length + parts[i].length > maxLine) { oversized = true; line = ""; }
          else line += parts[i];
        }
        if (i === parts.length - 1) break;
        if (oversized) send({ id: null, ok: false, error: "Request too large" });
        else void handle(line);
        line = "";
        oversized = false;
      }
    }
  } finally { if (agent.running) agent.cancel(); }
}

main().catch(e => {
  process.stderr.write(e.message + "\n");
  process.exitCode = 1;
});
