// Check the actual installer bytes and their already-generated CEF manifests before publishing.
const { readFileSync, statSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const { packagesFor, buildManifest, maxPackageBytes } = require("./packages.cjs");
const [directory,version,target="all"] = process.argv.slice(2);
const selected = packagesFor(version,"stable").filter(p => target === "all" || target === p.slug+"-"+p.arch);
assert(selected.length, "Unknown package target");
const sums = [];
for (const pkg of selected) {
  const stat = statSync(join(directory,pkg.file));
  assert(stat.isFile() && stat.size > 0 && stat.size <= maxPackageBytes, pkg.file);
  assert(statSync(join(directory,pkg.manifestFile)).size <= 4096, pkg.manifestFile);
  const bytes = readFileSync(join(directory,pkg.file));
  const manifest = readFileSync(join(directory,pkg.manifestFile));
  const actual = buildManifest(version,pkg,bytes);
  assert.deepEqual(JSON.parse(manifest), actual, pkg.manifestFile);
  sums.push(actual.sha256+"  "+pkg.file, createHash("sha256").update(manifest).digest("hex")+"  "+pkg.manifestFile);
}
writeFileSync(join(directory,"SHA256SUMS.txt"), sums.sort().join("\n")+"\n");
