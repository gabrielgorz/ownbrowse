#!/usr/bin/env node
// Local GitHub CLI double for the draft publication/retry test.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { basename } = require("node:path");
const file = process.env.FIXTURE_STATE;
const state = JSON.parse(readFileSync(file));
const [group, action, ...args] = process.argv.slice(2);
const tag = process.env.TAG, commit = process.env.RELEASE_COMMIT;
const save = () => writeFileSync(file, JSON.stringify(state));

if (group === "api") {
  if (action === "repos/fixture/project/commits/main") {
    console.log(state.branch);
  } else {
    assert.equal(action, "repos/fixture/project/releases/7");
    console.log(JSON.stringify(state.release));
  }
} else if (group === "release" && args[0] === tag) {
  switch (action) {
    case "view":
      if (!state.release) process.exit(1);
      console.log("7");
      break;
    case "create":
      assert.ok(!state.release && args.includes("--draft") && args.includes("--verify-tag"));
      assert.equal(args[args.indexOf("--target") + 1], commit);
      state.release = {tag_name:tag, target_commitish:commit, draft:true, prerelease:false, assets:[]};
      state.writes.push("create"); save(); break;
    case "upload": {
      assert.equal(state.release.draft, true);
      const name = basename(args[1]), assets = state.release.assets;
      const existing = assets.find(asset => asset.name === name);
      assert.equal(args.includes("--clobber"), Boolean(existing));
      const asset = existing ?? {name};
      if (!existing) assets.push(asset);
      state.writes.push([existing ? "clobber" : "upload",name]);
      if (state.interrupt) {
        state.interrupt = false;
        Object.assign(asset, {state:"uploaded", digest:"sha256:" + "0".repeat(64)});
        save();
        process.exit(1);
      }
      Object.assign(asset, {state:"uploaded", digest:"sha256:" + createHash("sha256").update(readFileSync(args[1])).digest("hex")});
      save(); break;
    }
    case "edit":
      assert.equal(state.release.draft,true);
      assert.ok(args.includes("--draft=false") && args.includes("--latest"));
      state.release.draft=false;
      state.writes.push("publish"); save(); break;
    default: throw Error("Unexpected release operation " + action);
  }
} else throw Error("Unexpected CLI invocation");
