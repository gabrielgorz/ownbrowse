// Boosts (CSS per site): proposals in boosts.json (the agent writes there, NOT trusted), approval sealed outside the config folder, and the injection into the page.
// CSS only: no JavaScript. The pure rules (validate, match the site, compare with the approved) live in boosts.js (tested).
const { tr } = require("./i18n.js");
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const BO = require("./boosts.js");
const S = require("./seals.js");

module.exports = function createBoosts({ CONFIG, DATA_DIR, key, pages, onChange, automatic = () => false }) {
  const PROPOSALS_FILE = path.join(CONFIG, "boosts.json"), APPROVED_FILE = path.join(DATA_DIR, "boosts-approved.json");
  const DISABLED_FILE = path.join(DATA_DIR, "boosts-disabled.json");
  const pendingMap = new Map(), inserted = new WeakMap(); let nextPending = 1, signature = "";   // wc -> key of the CSS we inserted into it

  function proposals() {
    let json; try { json = JSON.parse(fs.readFileSync(PROPOSALS_FILE, "utf8")); } catch (e) { json = e.code === "ENOENT" ? undefined : "invalid"; }
    return BO.cleanProposals(json);
  }
  const body = boosts => ({ version: 1, boosts });
  function readApproved() {
    try {
      const r = JSON.parse(fs.readFileSync(APPROVED_FILE, "utf8"));
      if (!Array.isArray(r.boosts) || !S.verify(key(), body(r.boosts), r.sealValue)) return [];   // edited outside the browser: nothing is valid
      return r.boosts.filter(b => b && typeof b.css === "string" && Array.isArray(b.sites) && b.id === BO.idOf(b));   // the id matches the content: the CSS cannot be swapped while keeping the id
    } catch { return []; }
  }
  function save(boosts) {
    const k = key(); if (!S.keyOk(k)) throw new Error(tr("no seal key"));
    fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(APPROVED_FILE + ".tmp", JSON.stringify({ ...body(boosts), sealValue: S.seal(k, body(boosts)) }, null, 2)); fs.renameSync(APPROVED_FILE + ".tmp", APPROVED_FILE);
    reapplyAll(); onChange?.();
  }
  // Automatic mode (default): every VALID proposal in boosts.json takes effect right away (filtered CSS only), except those the person turned off. With the lock on, only the approved and sealed ones.
  const disabledList = () => { try { const r = JSON.parse(fs.readFileSync(DISABLED_FILE, "utf8")); return Array.isArray(r) ? r.filter(x => typeof x === "string").slice(0, 100) : []; } catch { return []; } };
  const effective = () => automatic() ? proposals().valid.filter(b => !disabledList().includes(b.name)) : readApproved();
  function turnOn(name, isOn) { const d = disabledList().filter(x => x !== name); if (!isOn) d.push(name); fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(DISABLED_FILE, JSON.stringify(d)); reapplyAll(); onChange?.(); }
  const currentSignature = () => { let m = 0; try { m = fs.statSync(PROPOSALS_FILE).mtimeMs; } catch { /* no file */ } return `${automatic()}|${m}|${disabledList().join(",")}`; };
  const check = () => { const a = currentSignature(); if (a !== signature) { signature = a; reapplyAll(); onChange?.(); } };   // the watcher calls this: the boosts.json was edited or the lock was switched, the page changes by itself
  function list() {
    if (automatic()) { const off = disabledList(), { valid, refused } = proposals(); return { automatic: true, items: valid.map(p => ({ name: p.name, sites: p.sites, state: off.includes(p.name) ? "disabled" : "automatic", id: null })), refused }; }
    const approvedEntries = readApproved(), { valid, refused } = proposals();
    const items = valid.map(p => { const e = BO.proposalState(approvedEntries, p); return { name: p.name, sites: p.sites, state: e.state, id: e.boost?.id || null }; });
    // an approved one whose proposal disappeared (or changed) stays in effect until the person revokes it: shown so they can turn it off
    for (const a of approvedEntries) if (!valid.some(p => p.name === a.name && BO.idOf(p) === a.id)) items.push({ name: a.name, sites: a.sites, state: "orphan", id: a.id });
    return { automatic: false, items, refused };
  }
  function prepare(name) {
    const p = proposals().valid.find(x => x.name === name); if (!p) throw new Error(tr("unknown boost"));
    const id = nextPending++; pendingMap.set(id, p);
    return { id, name: p.name, sites: p.sites, css: p.css, lines: p.css.split("\n").length };
  }
  function approve(id) {
    const p = pendingMap.get(id); pendingMap.delete(id); if (!p) throw new Error(tr("the approval expired: ask again"));
    const newThing = { id: BO.idOf(p), name: p.name, sites: p.sites, css: p.css, approvedAt: Date.now() };
    save([...readApproved().filter(a => a.name.toLowerCase() !== p.name.toLowerCase()), newThing]);   // approving the same name again replaces the old one
    return newThing.id;
  }
  function revoke(id) { const approvedEntries = readApproved(); if (approvedEntries.some(a => a.id === id)) save(approvedEntries.filter(a => a.id !== id)); }

  // ---- injection: only on http(s) pages, in the main frame; on navigation the CSS goes away by itself and comes back on the next dom-ready
  async function apply(wc) {
    if (!wc || wc.isDestroyed()) return;
    const old = inserted.get(wc); inserted.delete(wc);
    if (old) { try { await wc.removeInsertedCSS(old); } catch { /* the page already switched */ } }
    const css = BO.cssForUrl(effective(), wc.getURL()); if (!css || wc.isDestroyed()) return;
    try { inserted.set(wc, await wc.insertCSS(css)); } catch { /* the page closed midway */ }
  }
  const reapplyAll = () => { for (const wc of pages()) apply(wc); };

  const attempt = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, error: e.message }; } };
  ipcMain.handle("boosts-list", () => list());
  ipcMain.handle("boosts-prepare", attempt(async (_e, name) => ({ review: prepare(String(name)) })));
  ipcMain.handle("boosts-approve", attempt(async (_e, id) => { approve(Number(id)); return {}; }));
  ipcMain.handle("boosts-toggle", attempt(async (_e, name, isOn) => { if (!automatic()) throw new Error(tr("with the lock on, use review and turn on")); turnOn(String(name), isOn === true); return {}; }));
  ipcMain.handle("boosts-revoke", attempt(async (_e, id) => { revoke(String(id)); return {}; }));
  return { list, prepare, approve, revoke, apply, check, turnOn, effective, readApproved, APPROVED_FILE, PROPOSALS_FILE };
};
