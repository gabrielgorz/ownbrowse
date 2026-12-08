const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { createHash } = require("node:crypto");
const { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, symlinkSync } = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { execFile, execFileSync } = require("node:child_process");
const run = require("node:util").promisify(execFile);
const { packagesFor, buildManifest } = require("./packages.cjs");
const { createUpdateSource } = require("./source.cjs");
const { saveVerified, verifiedHandoff } = require("./install-file.cjs");
const { stableDownloads } = require("../../../site/downloads.js");
const legacy = require("../../../src/main/updates.js");
const { parseSums } = require("../../../src/main/codeupdate.js");

function sample(type) {
  if (type === "deb") return Buffer.from("!<arch>\ndebian-binary ");
  if (type === "dmg") { const bytes = Buffer.alloc(512); bytes.write("koly"); return bytes; }
  if (type === "AppImage") {
    const bytes = Buffer.alloc(64);
    bytes.writeUInt32BE(0x7f454c46); bytes[4] = 2; bytes[5] = 1;
    bytes.write("AI\x02", 8); bytes.writeUInt16LE(62, 18); return bytes;
  }
  const bytes = Buffer.alloc(544);
  bytes.write("MZ"); bytes.writeUInt32LE(64, 60); bytes.write("PE\0\0", 64);
  for (const [pos, value] of [[68,0x014c],[70,1],[84,224],[88,0x10b]]) bytes.writeUInt16LE(value, pos);
  for (const [pos, value] of [[328,160],[332,352],[516,0xdeadbeef],[532,1],[536,32]]) bytes.writeUInt32LE(value, pos);
  bytes.write("NullsoftInst", 520);
  return bytes;
}

test("stable site, previous installer and CEF agree on four targets and generated SHA256SUMS", async t => {
  const installed = process.env.OWNBROWSE_STABLE_TEST_DIR;
  const version = require("../../../package.json").version;
  const pkgDir = mkdtempSync(path.join(tmpdir(), "ownbrowse-release-fixture-"));
  t.after(() => rmSync(pkgDir, {recursive:true, force:true}));
  const tag = "v" + version, repo = "gabrielgorz/ownbrowse";
  const url = "https://github.com/" + repo + "/releases/tag/" + tag;
  const base = url.replace("/tag/", "/download/") + "/";
  const release = { tag_name:tag, html_url:url, draft:false, prerelease:false, assets:[] };
  const packages = packagesFor(version, "stable");
  const target = process.env.OWNBROWSE_PACKAGE_TARGET;
  if (installed) assert.ok(packages.some(p => p.slug + "-" + p.arch === target), "Unknown real package target");
  for (const pkg of packages) {
    const real = installed && pkg.slug + "-" + pkg.arch === target;
    const bytes = real ? readFileSync(path.join(installed, pkg.file)) : sample(pkg.type);
    const manifest = Buffer.from(JSON.stringify(buildManifest(version, pkg, bytes)) + "\n");
    if (real) assert.deepEqual(manifest, readFileSync(path.join(installed, pkg.manifestFile)));
    for (const [name,data] of [[pkg.file, bytes], [pkg.manifestFile, manifest]]) {
      writeFileSync(path.join(pkgDir, name), data);
      release.assets.push({name, size:data.length, browser_download_url:base + name});
    }
    assert.equal(legacy.installerName(version, pkg.platform, pkg.arch, pkg.type === "AppImage"), pkg.file);
    assert.ok(legacy.installerAddress(base + pkg.file, url, pkg.file));
  }
  execFileSync(process.execPath, [path.join(__dirname, "release-assets.cjs"), pkgDir, version]);
  const sums = readFileSync(path.join(pkgDir, "SHA256SUMS.txt"), "utf8");
  release.assets.push({name:"SHA256SUMS.txt", size:Buffer.byteLength(sums), browser_download_url:base + "SHA256SUMS.txt"});
  const old = legacy.readRelease(release, repo);
  assert.equal(old.assets.sums, base + "SHA256SUMS.txt");
  assert.equal(old.assets.installer, base + legacy.installerName(version, process.platform, process.arch, !!process.env.APPIMAGE));
  assert.equal(Object.keys(parseSums(sums)).length, 8);
  assert.equal(Object.keys(stableDownloads(release)).length, 4);
  let served = release;
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    if (req.url === "/repos/" + repo + "/releases/latest") return res.end(JSON.stringify(served));
    const asset = release.assets.find(a => new URL(a.browser_download_url).pathname === req.url);
    if (!asset) return res.writeHead(404).end();
    require("node:fs").createReadStream(path.join(pkgDir, asset.name)).pipe(res);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const source = createUpdateSource((address, options) => fetch("http://127.0.0.1:" + server.address().port + address.pathname, options), "stable");
  for (const pkg of packages) {
    const count = seen.length;
    const candidate = await source.checkUpdate({target:{...pkg,portable:pkg.type === "AppImage"},current:"0.2.22"});
    assert.equal(candidate.file, pkg.file);
    assert.equal(seen.length - count, 2);
    assert.ok(seen.at(-1).endsWith("/" + pkg.manifestFile));
    const bytes = await source.downloadUpdate(candidate);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), parseSums(sums)[pkg.file]);
  }
  if (installed && process.env.STAGE) {
    const resources = process.platform === "darwin" ? path.join(process.env.STAGE,"Ownbrowse.app/Contents/Resources") : process.env.STAGE;
    const chain = path.join(resources,"toolchain");
    const bundledNode = path.join(chain,process.platform === "win32" ? "node.exe" : "node");
    const cli = path.join(chain,"experiments/rust-cef/updates/cli.cjs");
    const preload = path.join(pkgDir,"loopback.cjs");
    // Only this test process replaces transport. The installed CLI keeps its fixed release source.
    writeFileSync(preload, `const localFetch = global.fetch;
global.fetch = (url,options) => localFetch("http://127.0.0.1:${server.address().port}" + new URL(url).pathname, options);`);
    const launch = async (...args) => JSON.parse((await run(bundledNode,["--require",preload,cli,...args])).stdout);
    const downloads = path.join(pkgDir,"downloads");
    mkdirSync(downloads);
    const before = seen.length;
    const checked = await launch("check","0.2.22","","","");
    assert.equal(checked.file,old.assets.installer.split("/").pop());
    assert.equal(seen.length-before,2);
    await assert.rejects(launch("download","0.2.22",downloads,JSON.stringify({...checked,sha256:"0".repeat(64)}),""));
    assert.deepEqual(await launch("download","0.2.22",downloads,JSON.stringify(checked),""),{file:checked.file});
    assert.equal(createHash("sha256").update(readFileSync(path.join(downloads,checked.file))).digest("hex"),checked.sha256);
  }
  for (const patch of [{draft:true},{prerelease:true},{tag_name:"experimental-rust-cef-" + version},
    {tag_name:"v0.2.22"}, {assets:release.assets.filter(a => !a.name.startsWith("ownbrowse-cef-"))},
    {assets:release.assets.slice(0,-1)}, {assets:[...release.assets,release.assets[0]]}]) {
    served = {...release,...patch};
    assert.equal(stableDownloads(served), null);
    assert.equal(await source.checkUpdate({target:packages[0],current:"0.0.0"}), null);
  }
});

test("explicit system handoff rechecks the saved bytes and Linux only reveals the folder", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "ownbrowse-handoff-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const pkg = packagesFor("1.0.0","stable").find(p => p.platform === process.platform);
  const bytes = sample(pkg.type);
  const approved = buildManifest("1.0.0",pkg,bytes);
  await saveVerified(dir,pkg.file,bytes);
  await saveVerified(dir,pkg.file,bytes);
  const calls = [];
  const opener = (program,args) => calls.push([program,args]);
  await verifiedHandoff(dir,approved,"open",opener);
  assert.equal(calls.length,1);
  if (process.platform === "linux") assert.deepEqual(calls[0],["/usr/bin/xdg-open",[dir]]);
  else {
    const copy = process.platform === "darwin" ? calls[0][1][0] : calls[0][0];
    assert.notEqual(path.dirname(copy),dir);
    assert.deepEqual(readFileSync(copy),bytes);
    rmSync(path.dirname(copy),{recursive:true});
  }
  const changed = Buffer.from(bytes); changed[changed.length-1] ^= 1;
  writeFileSync(path.join(dir,pkg.file),changed);
  await assert.rejects(verifiedHandoff(dir,approved,"open",opener));
  assert.equal(calls.length,1);
});

test("release aggregation admits only the four installers, manifests and explicitly approved UI pair",
  {skip:process.platform === "win32"}, t => {
    const root = mkdtempSync(path.join(tmpdir(),"ownbrowse-aggregate-"));
    t.after(() => rmSync(root,{recursive:true,force:true}));
    const updates = path.join(root,"updates"), packaging = path.join(root,"packaging");
    const hosts = path.join(updates,"compatible-ui-hosts");
    const ui = path.join(root,"ui"), assets = path.join(root,"packages");
    for (const dir of [updates,packaging,hosts,ui,assets]) mkdirSync(dir);
    for (const name of ["rules.cjs","packages.cjs","release-assets.cjs","cef-ui-pack.cjs"]) {
      copyFileSync(path.join(__dirname,name),path.join(updates,name));
    }
    const verify = path.join(packaging,"verify-release.sh");
    copyFileSync(path.join(__dirname,"../packaging/verify-release.sh"),verify);
    const version="1.3.0";
    for (const pkg of packagesFor(version,"stable")) {
      const bytes=sample(pkg.type);
      writeFileSync(path.join(assets,pkg.file),bytes);
      writeFileSync(path.join(assets,pkg.manifestFile),JSON.stringify(buildManifest(version,pkg,bytes)));
    }
    const check = () => execFileSync("bash",[verify,version,assets,ui],{stdio:"pipe"});
    check();
    const sums = () => parseSums(readFileSync(path.join(assets,"SHA256SUMS.txt"),"utf8"));
    assert.equal(Object.keys(sums()).length,8);
    writeFileSync(path.join(assets,"other-artifact"),"unexpected");
    assert.throws(check);
    rmSync(path.join(assets,"other-artifact"));
    for (const file of ["index.html", "shell.js", "style.css", "customization.js"]) writeFileSync(path.join(ui,file),"fixture");
    writeFileSync(path.join(hosts,version+".json"),JSON.stringify({"darwin-arm64":"a".repeat(64)}));
    check();
    const sealed=sums();
    assert.equal(Object.keys(sealed).length,10);
    for (const file of ["cef-ui-manifest.json","cef-ui-"+version+".json"]) {
      assert.equal(sealed[file],createHash("sha256").update(readFileSync(path.join(assets,file))).digest("hex"));
    }
  });


test("partial draft retries repair an owned digest, and public or unrelated releases retain their bytes",
  {skip:process.platform === "win32"}, async t => {
    const root = mkdtempSync(path.join(tmpdir(),"ownbrowse-draft-"));
    t.after(() => rmSync(root,{recursive:true,force:true}));
    const bin = path.join(root,"bin"), assets = path.join(root,"packages");
    mkdirSync(bin); mkdirSync(assets); mkdirSync(path.join(root,"experiments"));
    symlinkSync(path.resolve(__dirname,".."),path.join(root,"experiments","rust-cef"));
    const version = "1.3.0", commit = "a".repeat(40);
    for (const pkg of packagesFor(version,"stable")) {
      const bytes = sample(pkg.type);
      writeFileSync(path.join(assets,pkg.file),bytes);
      writeFileSync(path.join(assets,pkg.manifestFile),JSON.stringify(buildManifest(version,pkg,bytes)));
    }
    const gh = path.join(bin,"gh"), fakeGit = path.join(bin,"git");
    copyFileSync(path.join(__dirname,"../tests/mock-github-release.cjs"),gh);
    chmodSync(gh,0o755);
    writeFileSync(fakeGit,'#!/bin/sh\ncase "$1" in fetch) exit 0 ;; rev-parse) echo "$RELEASE_COMMIT" ;; *) exit 1 ;; esac\n',{mode:0o755});
    const stateFile = path.join(root,"mock.json");
    const load = () => JSON.parse(readFileSync(stateFile));
    const save = s => writeFileSync(stateFile,JSON.stringify(s));
    const env = {...process.env,PATH:bin + path.delimiter + process.env.PATH, FIXTURE_STATE:stateFile,
      GITHUB_REPOSITORY:"fixture/project", GITHUB_REF:"refs/tags/v"+version, RELEASE_COMMIT:commit, VERSION:version, TAG:"v"+version};
    const publish = () => run("bash",[path.join(__dirname,"../packaging/publish.sh")],{cwd:root,env});
    save({writes:[],interrupt:true,branch:commit});
    await assert.rejects(publish());
    const partial = load();
    assert.equal(partial.release.draft,true);
    assert.equal(partial.release.assets.length,1);
    const asset = partial.release.assets[0].name;
    for (const patch of [
      {tag_name:"other"}, {target_commitish:"main", branch:"b".repeat(40)},
      {assets:[...partial.release.assets,{name:"foreign.zip"}]}, {assets:[...partial.release.assets,...partial.release.assets]},
      {draft:false},
    ]) {
      const {branch=commit,...fields} = patch;
      const before = {...partial,branch,release:{...partial.release,...fields}};
      save(before);
      await assert.rejects(publish());
      assert.deepEqual(load(),before);
    }
    partial.release.target_commitish="main";
    save(partial);
    await publish();
    const published = load();
    assert.equal(published.release.draft,false);
    assert.equal(published.release.assets.length,9);
    assert.deepEqual(published.writes.filter(op=>Array.isArray(op) && op[0]==="clobber"),[["clobber",asset]]);
    assert.equal(published.writes.at(-1),"publish");
    await publish();
    assert.deepEqual(load(),published);
  });
