const { createHash } = require("node:crypto");
const { readFileSync, lstatSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { isNewer } = require("./rules.cjs");

const files = ["index.html", "shell.js", "style.css", "customization.js"];
const targets = ["darwin-arm64", "linux-x64", "win32-x64"];
const manifestFile = "cef-ui-manifest.json";
const limit = 4 * 1024 * 1024;
const packFile = version => "cef-ui-" + version + ".json";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const hash = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s) && s.length === 64;
const decode = bytes => new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(bytes);
function exact(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value,k));
}
function validManifest(version, m) {
  return (version === "0.0.0" || isNewer(version,"0.0.0"))
    && exact(m, ["schema","runtime","channel","version","file","sha256","size","hosts"])
    && m.schema === 1 && m.runtime === "ownbrowse-cef" && m.channel === "stable"
    && m.version === version && m.file === packFile(version) && hash(m.sha256)
    && Number.isSafeInteger(m.size) && m.size > 0 && m.size <= limit
    && m.hosts && typeof m.hosts === "object" && !Array.isArray(m.hosts)
    && Object.keys(m.hosts).length > 0
    && Object.entries(m.hosts).every(([target, digest]) => targets.includes(target) && hash(digest));
}
function verifyPack(version, manifest, bytes) {
  if (!validManifest(version,manifest) || bytes.length !== manifest.size || sha(bytes) !== manifest.sha256) {
    throw Error("Invalid CEF shell manifest or digest");
  }
  const resources = JSON.parse(decode(bytes));
  if (!exact(resources, files) || !files.every(f => typeof resources[f] === "string"
      && resources[f].length && Buffer.byteLength(resources[f]) <= 1024 * 1024
      && !resources[f].includes("\0"))) throw Error("Invalid CEF shell resources");
  return resources;
}
function makePack(version, resources, hosts) {
  const bytes = Buffer.from(JSON.stringify(resources));
  const manifest = {schema:1,runtime:"ownbrowse-cef",channel:"stable",version,file:packFile(version),
    sha256:sha(bytes),size:bytes.length,hosts};
  verifyPack(version,manifest,bytes);
  return {manifest,bytes};
}
function read(path, cap) {
  const meta = lstatSync(path);
  if (!meta.isFile() || meta.size > cap) throw Error("Unexpected release input");
  const bytes = readFileSync(path);
  if (bytes.length !== meta.size) throw Error("Release input changed");
  return bytes;
}
if (require.main === module) {
  const [mode, version, dir, out, hosts] = process.argv.slice(2);
  if (!isNewer(version, "0.0.0")) throw Error("Invalid release version");
  if (mode === "pack") {
    const resources = Object.fromEntries(files.map(name => [name,decode(read(join(dir,name),1024*1024))]));
    const result = makePack(version,resources,JSON.parse(decode(read(hosts,4096))));
    writeFileSync(join(out,result.manifest.file),result.bytes,{flag:"wx"});
    writeFileSync(join(out,manifestFile),JSON.stringify(result.manifest)+"\n",{flag:"wx"});
  } else if (mode === "verify") {
    const raw = read(join(dir,manifestFile),4096);
    const manifest = JSON.parse(decode(raw));
    const bytes = read(join(dir,packFile(version)),limit);
    verifyPack(version,manifest,bytes);
    console.log(sha(bytes)+"  "+manifest.file+"\n"+sha(raw)+"  "+manifestFile);
  } else throw Error("Use pack or verify");
}
module.exports = { makePack, verifyPack, validManifest, manifestFile, packFile, sha, limit };
