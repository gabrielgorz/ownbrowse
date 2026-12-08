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
