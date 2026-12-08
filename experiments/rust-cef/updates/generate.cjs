const { readFileSync, statSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { packagesFor, maxPackageBytes, buildManifest } = require("./packages.cjs");

const [directory, target, version, channel = "experimental"] = process.argv.slice(2);
const selected = packagesFor(version,channel).filter(pkg => `${pkg.slug}-${pkg.arch}` === target);
if (!directory || !selected.length) throw new Error("Expected package directory, target and version");
for (const pkg of selected) {
  const packagePath = join(directory, pkg.file);
  const stat = statSync(packagePath);
  if (!stat.isFile() || stat.size > maxPackageBytes) throw new Error(`Invalid package: ${pkg.file}`);
  const manifest = buildManifest(version, pkg, readFileSync(packagePath));
  writeFileSync(join(directory, pkg.manifestFile), JSON.stringify(manifest) + "\n");
}
