// Build v2 assets for a runtime contract exported by a locally packaged app.
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const crypto = require("node:crypto");

const TREES = ["src", "defaults", "assets", "locales", "examples"];
const CU = require("../src/main/codeupdate.js");
const { manifestName, packName, validRuntime } = require("../src/main/codeprotocol.js");
const { identity } = require("./runtime-identity.js");

function walk(root, rel, out) {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel + "/" + e.name;
    if (e.isDirectory()) walk(root, r, out); else if (e.isFile() && e.name !== ".DS_Store") out.push(r);
  }
}
function header(name, size) {   // ustar; a name over 100 bytes goes into prefix + name
  const h = Buffer.alloc(512); let prefix = "", n = name;
  if (Buffer.byteLength(n) > 100) { const i = n.lastIndexOf("/", 155); prefix = n.slice(0, i); n = n.slice(i + 1); }
  if (Buffer.byteLength(n) > 100 || Buffer.byteLength(prefix) > 155) throw new Error(`Tar path too long: ${name}`);
  h.write(n, 0); h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116); h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136); h.write("        ", 148); h.write("0", 156); h.write("ustar\0" + "00", 257); h.write(prefix, 345);
  let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}
function pack(root, outDir, runtime, asVersion) {   // asVersion: the selftest stamps a newer version into the pack
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  if (!validRuntime(runtime) || runtime.identity !== identity(root) || runtime.electron !== lock.packages["node_modules/electron"].version) throw new Error("Source does not match the packaged runtime contract");
  const version = asVersion || JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version, files = ["package.json", ...CU.XTERM];
  for (const t of TREES) walk(root, t, files);
  const parts = [];
  for (const f of files.filter(f => f !== "src/boot.js").sort()) { let data = fs.readFileSync(path.join(root, f)); if (asVersion && f === "package.json") data = Buffer.from(JSON.stringify({ ...JSON.parse(data), version }, null, 2)); parts.push(header(f, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512)); }
  parts.push(Buffer.alloc(1024));
  const tar = Buffer.concat(parts), gz = zlib.gzipSync(tar, { level: 9 }), file = packName(version, runtime.target);
  const manifest = { protocol: 2, version, runtime, file, sha256: crypto.createHash("sha256").update(gz).digest("hex"), size: gz.length };
  const names = new Set(CU.readTar(tar).map(f => f.name));
  if (!CU.readManifest(manifest) || !CU.REQUIRED.every(f => names.has(f))) throw new Error("Invalid code pack");
  fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, file), gz); fs.writeFileSync(path.join(outDir, manifestName(runtime.target)), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}
module.exports = { pack, header };
if (require.main === module) {
  const [, , contract, outDir] = process.argv;
  if (!contract || !outDir) throw new Error("Usage: node scripts/pack-code.js <runtime-contract.json> <output-directory>");
  const m = pack(path.join(__dirname, ".."), path.resolve(outDir), JSON.parse(fs.readFileSync(contract, "utf8")));
  console.log(`${m.file}  ${m.size} bytes  Electron ${m.runtime.electron}`);
}
