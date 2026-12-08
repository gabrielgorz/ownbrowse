const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { packages, buildManifest } = require("./packages.cjs");
const { createUpdateSource } = require("./source.cjs");

test("fetches release and manifest before consent, then verifies downloaded bytes", async t => {
  const installer = process.env.OWNBROWSE_UPDATE_TEST_NSIS;
  const bytes = installer
    ? readFileSync(installer)
    : Buffer.from("6b6f6c79" + "00".repeat(508), "hex");
  const pkg = packages.find(pkg => pkg.type === (installer ? "exe" : "dmg"));
  const target = { platform: pkg.platform, arch: pkg.arch };
  const published = installer ? readFileSync(installer + ".json") : null;
  const manifest = published ? JSON.parse(published) : buildManifest("1.10.0", pkg, bytes);
  const manifestBytes = published ?? Buffer.from(JSON.stringify(manifest));
  const release = {
    tag_name: `experimental-rust-cef-${manifest.version}`, draft: false, prerelease: false,
    assets: [
      { name: pkg.file, size: bytes.length, browser_download_url: "https://example.invalid/not-trusted" },
      { name: pkg.manifestFile, size: manifestBytes.length },
    ],
  };
  const seen = [];
  const path = `/gabrielgorz/ownbrowse/releases/download/${release.tag_name}/`;
  let failure;
  const server = createServer((req, res) => {
    seen.push(req.url);
    if (req.url === "/repos/gabrielgorz/ownbrowse/releases?per_page=30") {
      res.end(JSON.stringify([{ ...release, tag_name: "v9.0.0" }, release]));
    } else if (req.url === path + pkg.manifestFile) {
      res.end(manifestBytes);
    } else if (req.url === path + pkg.file) {
      res.writeHead(302, { location: failure === "redirect"
        ? "https://example.invalid/package" : "https://release-assets.githubusercontent.com/fixture" }).end();
    } else if (req.url === "/fixture") {
      if (failure === "oversize") return res.end(Buffer.concat([bytes, Buffer.of(0)]));
      if (failure === "short") return res.end(bytes.subarray(0, -1));
      if (failure === "digest") {
        const altered = Buffer.from(bytes);
        altered[altered.length - 1] ^= 1;
        return res.end(altered);
      }
      res.end(bytes);
    } else res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const source = createUpdateSource((url, options) => fetch(
    `http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`, options));
  assert.equal(await source.checkUpdate({ target, current: manifest.version }), null);
  assert.equal(seen.length, 1);
  const candidate = await source.checkUpdate({ target, current: "0.0.0" });
  assert.deepEqual(candidate, manifest);
  assert.equal(seen.at(-1), path + pkg.manifestFile);
  assert.equal(seen.includes(path + pkg.file), false);
  await assert.rejects(source.downloadUpdate({ ...candidate }));
  assert.deepEqual(await source.downloadUpdate(candidate), bytes);
  if (installer) return;
  for (failure of ["redirect", "oversize", "short", "digest"]) {
    await assert.rejects(source.downloadUpdate(candidate));
  }
});

test("the stable feed only offers a compatible shell and verifies both release sums", async () => {
  const { packagesFor } = require("./packages.cjs");
  const { makePack, manifestFile, sha } = require("./cef-ui-pack.cjs");
  const version = "0.3.1";
  const target = {platform:"darwin",arch:"arm64"};
  const host = "a".repeat(64);
  const files = {"index.html":"<html>", "shell.js":"// shell", "style.css":"/* style */", "customization.js":"// customization"};
  const {manifest, bytes} = makePack(version, files, {"darwin-arm64":host});
  const published = new Map();
  for (const pkg of packagesFor(version,"stable")) {
    const installer = Buffer.from("synthetic installer");
    published.set(pkg.file,installer);
    published.set(pkg.manifestFile,Buffer.from(JSON.stringify({version, platform:pkg.platform, arch:pkg.arch, type:pkg.type, file:pkg.file, size:installer.length, sha256:sha(installer)})));
  }
  const raw = Buffer.from(JSON.stringify(manifest));
  const sums = Buffer.from(sha(raw)+"  "+manifestFile+"\n"+manifest.sha256+"  "+manifest.file+"\n");
  published.set(manifestFile,raw);
  published.set(manifest.file,bytes);
  published.set("SHA256SUMS.txt",sums);
  const release = {tag_name:"v"+version,draft:false,prerelease:false,
    assets:[...published].map(([name,buf]) => ({name,size:buf.length,
      browser_download_url:"https://github.com/gabrielgorz/ownbrowse/releases/download/v"+version+"/"+name}))};
  const calls = [];
  const source = createUpdateSource(url => {
    calls.push(url.href);
    if (url.hostname === "api.github.com") return Response.json(release);
    const asset = published.get(url.pathname.split("/").at(-1));
    return new Response(asset,{status:asset ? 200 : 404});
  },"stable");
  const check = hash => source.checkUpdate({target,current:"0.3.0",host:hash});
  assert.equal((await check("b".repeat(64))).ui, undefined);
  const candidate = await check(host);
  assert.deepEqual(JSON.parse(candidate.ui),manifest);
  assert.equal(calls.some(url => url.endsWith("/"+manifest.file)),false);
  await assert.rejects(source.downloadUi({...candidate}));
  assert.equal((await source.downloadUi(candidate)).bytes,bytes.toString());
  published.set(manifest.file,Buffer.alloc(bytes.length));
  await assert.rejects(source.downloadUi(candidate));
  published.set("SHA256SUMS.txt",Buffer.alloc(sums.length,32));
  assert.equal((await check(host)).ui,undefined);
});
