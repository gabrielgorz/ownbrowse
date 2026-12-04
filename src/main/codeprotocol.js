// Release asset names are deliberately invisible to clients that accept v1.
const platform = process.platform === "linux" && !process.report.getReport().header.glibcVersionRuntime
  ? "linuxmusl" : process.platform;
const target = `${platform}-${process.arch}`;
const manifestName = target => `ownbrowse-code-v2-${target}.json`;
const packName = (version, target) => `ownbrowse-code-v2-${version}-${target}.tar.gz`;
const runtimeKeys = ["electron", "abi", "target", "identity"];
const SHA_RE = /^[0-9a-f]{64}$/;
function validRuntime(r) {
  return r && typeof r === "object" && typeof r.electron === "string" && /^\d+\.\d+\.\d+$/.test(r.electron)
    && typeof r.abi === "string" && /^\d+$/.test(r.abi)
    && typeof r.target === "string" && /^(darwin|win32|linux|linuxmusl)-(x64|arm64)$/.test(r.target)
    && typeof r.identity === "string" && SHA_RE.test(r.identity);
}
const matchesRuntime = (a, b) => !!(validRuntime(a) && validRuntime(b) && runtimeKeys.every(k => a[k] === b[k]));
module.exports = { target, manifestName, packName, validRuntime, matchesRuntime, SHA_RE };
