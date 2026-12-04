// Factory release entry point. Nothing is pushed without a confirmed Deploy action.
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const assert = require("node:assert/strict");

const pkg = require("../package.json");
const repo = pkg.ownbrowse.updateRepo;
const tag = "v" + pkg.version;
const run = (bin, ...args) => execFileSync(bin, args, { encoding: "utf8", timeout: 90000, maxBuffer: 2 ** 21 }).trim();
const git = (...args) => run("git", ...args);
const gh = (...args) => run("gh", ...args);
const list = args => JSON.parse(gh("run", "list", "-R", repo, ...args, "--limit", "10", "--json", "databaseId,status,conclusion"));

function localPlan() {
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
  assert.match(tag, /^v\d+\.\d+\.\d+$/);
  const branch = git("branch", "--show-current");
  assert.match(branch, /^factory\/[0-9a-f-]{36}$/);
  assert.equal(git("status", "--porcelain"), "", "Commit the worktree before release");
  const url = git("remote", "get-url", "origin");
  assert.ok(["https://github.com/" + repo, "https://github.com/" + repo + ".git",
    "git@github.com:" + repo + ".git"].includes(url), "Unexpected deployment remote");
  return { branch, commit: git("rev-parse", "HEAD") };
}

async function gate(workflow, branch, commit, deadline) {
  while (Date.now() < deadline) {
    let observed;
    try { observed = list(["-w", workflow, "--branch", branch, "--commit", commit])[0]; }
    catch { /* GitHub can return a transient 5xx while polling. */ }
    if (observed?.status === "completed") {
      assert.equal(observed.conclusion, "success", workflow + " did not pass");
      return;
    }
    await wait(12000);
  }
  throw new Error("Timed out waiting for " + workflow + " for the confirmed revision");
}

async function main() {
  const { branch, commit } = localPlan();
  if (process.argv.includes("--check")) {
    console.log(JSON.stringify({ repo, tag, branch, target: "origin/main", ci: "ci.yml", release: "release.yml", commit, codeUpdate: pkg.ownbrowse.codeUpdate === true }));
    return;
  }
  gh("auth", "status", "--hostname", "github.com");
  git("fetch", "origin", "main");
  const main = git("rev-parse", "origin/main");
  git("merge-base", "--is-ancestor", main, commit);
  const tagged = git("ls-remote", "origin", "refs/tags/" + tag, "refs/tags/" + tag + "^{}");
  if (tagged) {
    const rows = tagged.split("\n").map(line => line.split(/\s+/));
    const sha = rows.find(([, ref]) => ref.endsWith("^{}"))?.[0] ?? rows[0][0];
    assert.equal(sha, commit, "Tag already points to another revision");
  } else {
    run("npm", "test");
    git("push", "origin", "HEAD:refs/heads/main");
    await gate("ci.yml", "main", commit, Date.now() + 13 * 60 * 1000);
    assert.equal(git("ls-remote", "origin", "refs/heads/main").split(/\s+/)[0], commit,
      "Main advanced after CI; review the new release candidate before tagging");
    try { assert.equal(git("rev-parse", tag + "^{}"), commit); }
    catch (error) { if (!Number.isInteger(error.status)) throw error; git("tag", "-a", tag, commit, "-m", "Ownbrowse " + pkg.version); }
    git("push", "origin", "refs/tags/" + tag);
  }
  await gate("release.yml", tag, commit, Date.now() + 13 * 60 * 1000);
  const release = JSON.parse(gh("api", "repos/" + repo + "/releases/latest"));
  assert.equal(release.tag_name, tag);
  assert.ok(!release.draft && !release.prerelease);
  const dir = mkdtempSync(join(tmpdir(), "ownbrowse-release-"));
  try {
    gh("release", "download", tag, "-R", repo, "--pattern", "SHA256SUMS.txt", "-D", dir);
    const sums = new Map(readFileSync(join(dir, "SHA256SUMS.txt"), "utf8").trim().split("\n")
      .map(line => { const [sha, name] = line.trim().split(/\s+/); return [name, sha]; }));
    const installers = [".dmg", ".exe", ".deb", ".AppImage"];
    assert.ok(installers.every(ext => release.assets.some(asset => asset.name.endsWith(ext))), "Missing installer");
    for (const asset of release.assets.filter(asset => asset.name !== "SHA256SUMS.txt"))
      assert.equal(asset.digest, "sha256:" + sums.get(asset.name), "Asset digest mismatch: " + asset.name);
    if (pkg.ownbrowse.codeUpdate === true) {
      for (const target of ["darwin-arm64", "win32-x64", "linux-x64"]) {
        assert.ok(sums.has("ownbrowse-code-v2-" + target + ".json"), "Missing v2 manifest: " + target);
        assert.ok(sums.has("ownbrowse-code-v2-" + pkg.version + "-" + target + ".tar.gz"), "Missing v2 pack: " + target);
      }
    }
    console.log(release.html_url);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
