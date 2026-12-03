// Builds the code-only update: ownbrowse-code-<version>.tar.gz (src, defaults, assets, locales, examples, package.json and the few xterm files the terminal page needs)
// and code-manifest.json. Usage: node scripts/pack-code.js [outDir]. The release workflow runs it once and lists both files in SHA256SUMS.txt.
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const crypto = require("node:crypto");

const TREES = ["src", "defaults", "assets", "locales", "examples"];
const XTERM = ["node_modules/@xterm/xterm/css/xterm.css", "node_modules/@xterm/xterm/lib/xterm.js", "node_modules/@xterm/addon-fit/lib/addon-fit.js"];

function walk(root, rel, out) {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel + "/" + e.name;
    if (e.isDirectory()) walk(root, r, out); else if (e.isFile() && e.name !== ".DS_Store") out.push(r);
  }
}
function header(name, size) {   // ustar; a name over 100 bytes goes into prefix + name
  const h = Buffer.alloc(512); let prefix = "", n = name;
  if (Buffer.byteLength(n) > 100) { const i = n.lastIndexOf("/", 155); prefix = n.slice(0, i); n = n.slice(i + 1); }
  h.write(n, 0); h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116); h.write(size.toString(8).padStart(11, "0") + "\0", 124);
  h.write("00000000000\0", 136); h.write("        ", 148); h.write("0", 156); h.write("ustar\0" + "00", 257); h.write(prefix, 345);
  let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}
function pack(root, outDir, asVersion) {   // asVersion: the selftest stamps a newer version into the pack
  const version = asVersion || JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version, files = ["package.json", ...XTERM];
  for (const t of TREES) walk(root, t, files);
  const parts = [];
  for (const f of files.sort()) { let data = fs.readFileSync(path.join(root, f)); if (asVersion && f === "package.json") data = Buffer.from(JSON.stringify({ ...JSON.parse(data), version }, null, 2)); parts.push(header(f, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512)); }
  parts.push(Buffer.alloc(1024));
  const gz = zlib.gzipSync(Buffer.concat(parts), { level: 9 }), file = `ownbrowse-code-${version}.tar.gz`;
  const manifest = { version, electron: require(path.join(root, "node_modules", "electron", "package.json")).version, file, sha256: crypto.createHash("sha256").update(gz).digest("hex"), size: gz.length };
  fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, file), gz); fs.writeFileSync(path.join(outDir, "code-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}
module.exports = { pack, header };
if (require.main === module) { const m = pack(path.join(__dirname, ".."), path.resolve(process.argv[2] || "code-pack")); console.log(`${m.file}  ${m.size} bytes  electron ${m.electron}`); }
