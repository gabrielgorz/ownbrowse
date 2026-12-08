// Check the actual installer bytes and their already-generated CEF manifests before publishing.
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const { packagesFor, buildManifest } = require("./packages.cjs");
const [directory,version,target="all"] = process.argv.slice(2);
const selected = packagesFor(version,"stable").filter(p => target === "all" || target === p.slug+"-"+p.arch);
assert(selected.length, "Unknown package target");
const sums = [];
for (const pkg of selected) {
  const bytes = readFileSync(join(directory,pkg.file));
  const manifest = readFileSync(join(directory,pkg.manifestFile));
  const actual = buildManifest(version,pkg,bytes);
  assert.deepEqual(JSON.parse(manifest), actual, pkg.manifestFile);
  sums.push(actual.sha256+"  "+pkg.file, createHash("sha256").update(manifest).digest("hex")+"  "+pkg.manifestFile);
}
writeFileSync(join(directory,"SHA256SUMS.txt"), sums.sort().join("\n")+"\n");
