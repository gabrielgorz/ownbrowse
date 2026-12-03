const { tr } = require("./i18n.js");
// Site permissions (camera, location...): pure rules, tested with `npm test`. The request comes from a page (untrusted data).
const VERSION = 1;
// What CAN be asked of the person, and how it shows up in the request text. Everything that is not here (nor in ALLOWED) is denied without asking.
const ASKS = {
  media: "use the camera or the microphone", geolocation: "know your location", notifications: "show notifications",
  "clipboard-read": "read what you copied", midi: "use MIDI devices",
};
const ALLOWED = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock"]);   // do not expose the person

const originOf = url => { try { const u = new URL(url); return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null; } catch { return null; } };

function requestText(origin, permission, kinds) {
  let o = origin; try { o = new URL(origin).host; } catch { /* shows how it came */ }
  let o_ = ASKS[permission] || tr("use a feature of the computer");
  if (permission === "media" && Array.isArray(kinds)) {
    const v = kinds.includes("video"), a = kinds.includes("audio");
    o_ = v && a ? tr("use the camera and the microphone") : v ? tr("use the camera") : a ? tr("use the microphone") : o_;
  }
  return tr("{0} wants to {1}", o, o_);
}

// "allow" | "deny" | undefined (never decided)
const decision = (sites, origin, permission) => sites[origin]?.[permission];

// Reads permissions.json (it may have been edited or corrupted): only http(s) origins, known permissions, allow/deny values.
function cleanPermissions(d) {
  const sites = {};
  if (!d || typeof d !== "object" || (d.version !== undefined && d.version !== VERSION) || typeof d.sites !== "object" || d.sites === null) return sites;
  for (const [o, ps] of Object.entries(d.sites).slice(0, 2000)) {
    if (originOf(o) !== o || typeof ps !== "object" || ps === null) continue;
    for (const [p, v] of Object.entries(ps)) if (p in ASKS && (v === "allow" || v === "deny")) (sites[o] ||= {})[p] = v;
  }
  return sites;
}
module.exports = { VERSION, ASKS, ALLOWED, originOf, requestText, decision, cleanPermissions };
