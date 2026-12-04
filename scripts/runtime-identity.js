// electron-builder beforePack hook. Stamp the locked dependency and packaging recipe
// into resources, outside both app.asar and the replaceable code tree.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

function identity(root) {
  const read = file => fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
  const pkg = JSON.parse(read("package.json"));
  const { "": project, ...locked } = JSON.parse(read("package-lock.json")).packages;
  if (!project || !locked["node_modules/electron"]) throw new Error("Missing runtime lock");
  return createHash("sha256").update(JSON.stringify([
    pkg.main, pkg.type, pkg.dependencies, pkg.optionalDependencies, pkg.build,
    locked, read("scripts/runtime-identity.js"), read("scripts/adhoc-sign.js"),
    read("src/boot.js"), read("src/main/codeprotocol.js"), read("src/main/codeupdate.js"),
    read("src/main/bundled-runtime.js"), read("src/main/copilot-sdk.mjs"),
  ])).digest("hex");
}
exports.identity = identity;
exports.default = async ({ packager }) => {
  const root = packager.projectDir, dir = path.resolve(root, packager.config.directories.output);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "runtime-identity.json"), JSON.stringify(identity(root)));
};
