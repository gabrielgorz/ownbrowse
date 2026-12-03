const { tr } = require("./i18n.js");
// Password manager: PURE rules (origins, validation, CSV, never-list), tested with `npm test`. Everything from a page or from a CSV is untrusted data.
const MAX_ENTRIES = 5000, MAX_FIELD = 1024, MAX_CSV = 5 * 1024 * 1024;

// Exact origin (scheme + host + port) of a page, or "" if passwords must not be saved or filled there: only https, or http on localhost / 127.0.0.1.
function originOf(url) {
  try {
    const u = new URL(url);
    if (u.username || u.password) return "";
    if (u.protocol === "https:" || (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"))) return u.origin;
  } catch {}
  return "";
}
const sameOrigin = (a, b) => { const x = originOf(a); return !!x && x === originOf(b); };   // never a prefix or suffix match: "https://a.com" is not "https://a.com.evil.test"
const forOrigin = (entries, origin) => origin ? entries.filter(e => e.origin === origin) : [];

const isText = (v, max = MAX_FIELD) => typeof v === "string" && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);   // no control characters
// The secret part of an entry. A password too long is refused, never cut (a cut password would be a wrong one).
function cleanSecret(s) {
  if (!s || typeof s !== "object") return null;
  const { username = "", password, note = "" } = s;
  if (!isText(username) || !isText(note) || !isText(password) || !password) return null;
  return { username, password, note };
}
// What the page's preload reports after a submit: the origin comes from main, never from here.
const cleanCapture = m => m && typeof m === "object" ? cleanSecret({ username: m.username, password: m.password }) : null;

// Never-save list: plain origins, deduplicated, bounded.
function addNever(list, origin) { return origin && !list.includes(origin) && list.length < MAX_ENTRIES ? [...list, origin] : list; }

// ---- CSV (RFC 4180: quotes, doubled quotes, CRLF, BOM). Parsing a huge or hostile file stays linear.
function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false;
  const s = String(text).replace(/^﻿/, "").slice(0, MAX_CSV);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === "") q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.length > 1 || row[0] !== "") rows.push(row); row = []; }
    else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const csvCell = v => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
const HEAD = ["name", "url", "username", "password", "note"];   // Chrome's own columns, so the file opens everywhere
const formatCsv = list => [HEAD.join(","), ...list.map(e => [new URL(e.origin).hostname, e.origin, e.username, e.password, e.note || ""].map(csvCell).join(","))].join("\r\n") + "\r\n";
const COLUMNS = { url: ["url", "origin", "website", "hostname", "login_uri"], username: ["username", "login", "user", "login_username"], password: ["password", "login_password"], note: ["note", "notes"] };
// Chrome / Firefox / generic columns -> { rows: valid logins, invalid: count }. Rows whose url is not an allowed origin or whose fields are bad are counted, never kept.
function parseLogins(text) {
  const [head, ...body] = parseCsv(text); if (!head) return { rows: [], invalid: 0 };
  const names = head.map(h => h.trim().toLowerCase());
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([k, alias]) => [k, names.findIndex(n => alias.includes(n))]));
  if (at.url < 0 || at.password < 0) throw new Error(tr("this file has no url and password columns"));
  const rows = []; let invalid = 0;
  for (const r of body.slice(0, MAX_ENTRIES * 2)) {
    const origin = originOf(r[at.url] || ""), secret = cleanSecret({ username: at.username < 0 ? "" : r[at.username] || "", password: r[at.password] || "", note: at.note < 0 ? "" : r[at.note] || "" });
    if (origin && secret) rows.push({ origin, ...secret }); else invalid++;
  }
  return { rows, invalid };
}
const isDuplicate = (entries, x) => entries.some(e => e.origin === x.origin && e.username === x.username);
module.exports = { MAX_ENTRIES, MAX_FIELD, MAX_CSV, originOf, sameOrigin, forOrigin, cleanSecret, cleanCapture, addNever, parseCsv, formatCsv, parseLogins, isDuplicate };
