// Boosts: CSS per site, PURE rules (validate proposals, match the site, find the approved one), tested with `npm test`.
// boosts.json lives in the folder the AI agent writes to: it is a PROPOSAL, untrusted data. It only becomes style on a page after the person approves
// the exact CSS for the exact sites (approval sealed outside that folder, in boostshost.js). CSS only: no JavaScript runs on the page.
const { tr } = require("./i18n.js");
const crypto = require("node:crypto");
const { canonical } = require("./seals.js");

const MAX_BOOSTS = 30, MAX_SITES = 10, MAX_CSS = 20000;
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;            // \n \r \t are allowed in CSS
const HOSTNAME_RE = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;      // example.com or *.example.com (no scheme, port or path)
const LOCAL_HOST = /^(localhost|(\d{1,3}\.){3}\d{1,3})$/;                                // for developers: localhost or an exact IPv4 (no wildcard)
const HOST = { test: h => HOSTNAME_RE.test(h) || LOCAL_HOST.test(h) };

// CSS can read/send page data without JavaScript (url(...) in an attribute selector) and load more CSS (@import): only what is visual and local stays.
const FORBIDDEN_IN_CSS = [
  [/@import/i, "@import (loads CSS from outside)"],
  [/url\s*\(\s*(?!["']?data:image\/)/i, "url() that is not a data: image (it can send page data outside)"],
  [/image-set\s*\(|-webkit-image-set/i, "image-set()"],
  [/@font-face/i, "@font-face"],
  [/expression\s*\(|behavior\s*:|-moz-binding|javascript:/i, "script in CSS"],
  [/<\/?style|<\/?script|<!--/i, "HTML markup inside the CSS"],
];
const withoutComments = css => css.replace(/\/\*[\s\S]*?\*\//g, " ");          // the filter looks at the CSS without comments (and at the whole CSS too: a comment hides nothing)
// CSS can write "u\72l(" (escape): any backslash outside a content value is refused outright.
const HAS_ESCAPE = /\\/;

function validateProposal(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return { error: tr("each boost must be an object") };
  const name = typeof p.name === "string" ? p.name.trim() : "";
  if (!name || name.length > 40 || CONTROL_CHARS.test(name) || /[\r\n]/.test(name)) return { error: tr('"name" must have 1 to 40 characters, on one line') };
  const sites = p.sites;
  if (!Array.isArray(sites) || !sites.length || sites.length > MAX_SITES) return { error: tr("\"sites\" of «{0}» must be a list of 1 to {1} sites", name, MAX_SITES) };
  const cleaned = [];
  for (const s of sites) {
    const h = typeof s === "string" ? s.trim().toLowerCase() : "";
    if (!HOST.test(h)) return { error: tr("invalid site in «{0}»: use example.com or *.example.com (no https://, port or path)", name) };
    if (!cleaned.includes(h)) cleaned.push(h);
  }
  const css = p.css;
  if (typeof css !== "string" || !css.trim() || css.length > MAX_CSS || CONTROL_CHARS.test(css)) return { error: tr("\"css\" of «{0}» must be a text of up to {1} characters", name, MAX_CSS) };
  if (HAS_ESCAPE.test(css)) return { error: tr("\"css\" of «{0}» has a backslash (\\): it is not accepted, because it hides forbidden words", name) };
  const visible = withoutComments(css);
  for (const [re, ruleName] of FORBIDDEN_IN_CSS) if (re.test(visible) || re.test(css)) return { error: tr("\"css\" of «{0}» uses {1}: only visual, local CSS is accepted", name, ruleName) };
  return { boost: { name, sites: cleaned, css } };
}
function cleanProposals(json) {
  const list = Array.isArray(json) ? json : (json && Array.isArray(json.boosts) ? json.boosts : null);
  if (!list) return { valid: [], refused: json === undefined || json === null ? [] : [{ reason: tr("boosts.json must be a list of boosts") }] };
  const valid = [], refused = [], names = new Set();
  for (const p of list.slice(0, MAX_BOOSTS * 2)) {
    const r = validateProposal(p);
    if (r.error) { refused.push({ name: typeof p?.name === "string" ? p.name.slice(0, 40) : undefined, reason: r.error }); continue; }
    if (names.has(r.boost.name.toLowerCase())) { refused.push({ name: r.boost.name, reason: tr("repeated name") }); continue; }
    if (valid.length >= MAX_BOOSTS) { refused.push({ name: r.boost.name, reason: tr("more than {0} boosts", MAX_BOOSTS) }); continue; }
    names.add(r.boost.name.toLowerCase()); valid.push(r.boost);
  }
  return { valid, refused };
}

const idOf = ({ sites, css }) => crypto.createHash("sha256").update(canonical({ sites, css })).digest("hex").slice(0, 16);
// "example.com" matches only itself; "*.example.com" matches subdomains (not example.com itself: list both if you want).
function matchSite(defaultValue, host) {
  host = String(host || "").toLowerCase().replace(/\.$/, "");
  return defaultValue.startsWith("*.") ? host.endsWith(defaultValue.slice(1)) && host.length > defaultValue.length - 1 : host === defaultValue;
}
const hostOf = url => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname : null; } catch { return null; } };
const cssForUrl = (approvedList, url) => { const h = hostOf(url); return h ? approvedList.filter(b => b.sites.some(s => matchSite(s, h))).map(b => b.css).join("\n") : ""; };
// Compares a proposal with the approved one: "approved" | "changed" (same name, other CSS or other sites) | "new".
function proposalState(approvedList, proposal) {
  const same = approvedList.find(a => a.name === proposal.name && a.id === idOf(proposal));
  if (same) return { state: "approved", boost: same };
  return approvedList.some(a => a.name.toLowerCase() === proposal.name.toLowerCase()) ? { state: "changed" } : { state: "new" };
}
module.exports = { MAX_BOOSTS, MAX_SITES, MAX_CSS, validateProposal, cleanProposals, idOf, matchSite, hostOf, cssForUrl, proposalState };
