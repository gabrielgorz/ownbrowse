// Seals: an approval only counts if it was written BY the browser. Pure rules, tested with `npm test`.
// Problem it solves: the AI agent writes in the configuration folder. Without a seal, it could edit a plugin, recalculate the hash and
// rewrite the lock, and the "approval" would go through. The seal is an HMAC whose key lives OUTSIDE that folder (in the app's data folder).
const crypto = require("node:crypto");

// Canonical JSON: keys in order, so the same content always gives the same seal.
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
const newKey = () => crypto.randomBytes(32).toString("hex");
const keyOk = c => typeof c === "string" && /^[0-9a-f]{64}$/.test(c);
const seal = (key, object) => crypto.createHmac("sha256", Buffer.from(key, "hex")).update(canonical(object)).digest("hex");
// Constant-time comparison; false for anything that is not a valid seal.
function verify(key, object, sealValue) {
  if (!keyOk(key) || typeof sealValue !== "string" || !/^[0-9a-f]{64}$/.test(sealValue)) return false;
  const a = Buffer.from(seal(key, object), "hex"), b = Buffer.from(sealValue, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
module.exports = { canonical, newKey, keyOk, seal, verify };
