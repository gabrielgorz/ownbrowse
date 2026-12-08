const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {catalog} = require("./catalog.cjs");

test("the original validation and installed AI catalog are used without running proposals", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"ob-catalog-"));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const windows = process.platform === "win32";
  const claude = path.join(root, windows ? "claude.exe" : "claude");
  fs.writeFileSync(claude, "synthetic executable", {mode:0o700});
  if (windows) {
    fs.writeFileSync(path.join(root,"copilot.cmd"),"synthetic shim");
    const dir = path.join(root,"node_modules","@github","copilot-win32-"+process.arch);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,"copilot.exe"),"synthetic executable");
  }
  const p = {name:"Fixture",command:claude,cwd:"~/work",args:["one word",";literal",""]};
  const doc = {terminals:[p,{...p,name:"Denied",command:"cmd;bad"},p]};
  const run = fixture => catalog(doc,root,{PATH:root},process.platform,fixture);
  const found = run(false);
  assert.deepEqual(found.map(p=>p.name), windows ? ["Claude Code","GitHub Copilot CLI","Fixture"] : ["Claude Code","Fixture"]);
  assert.deepEqual(found.at(-1), {...p,cwd:path.join(root,"work")});
  assert.deepEqual(run(true).map(p=>p.name), ["Fixture"]);
  if (!windows) {
    const bin = path.join(root,".local","bin");
    fs.mkdirSync(bin,{recursive:true});
    fs.renameSync(claude,path.join(bin,"claude"));
    assert.equal(run(false)[0].command,path.join(bin,"claude"));
  }
});
