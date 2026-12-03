// Interface translations. English is the source language: a text is its own key; the main process sends the catalog of the chosen language.
// A key with placeholders uses {0}, {1}... in the order of the values passed to tr().
let CATALOG = {};
const fillIn = (s, args) => args.length ? s.replace(/\{(\d+)\}/g, (m, i) => (+i < args.length ? String(args[+i]) : m)) : s;
function tr(key, ...args) { return fillIn(Object.hasOwn(CATALOG, key) ? CATALOG[key] : key, args); }
// Static HTML (title, aria-label, placeholder and the text of buttons/labels): the English original is remembered the first time, so switching language back and forth works.
const ORIGINALS = new WeakMap();
function applyStaticTexts() {
  for (const el of document.querySelectorAll("[title], [aria-label], [placeholder], button, label")) {
    const o = ORIGINALS.get(el) || ORIGINALS.set(el, {}).get(el);
    for (const a of ["title", "aria-label", "placeholder"]) if (el.hasAttribute(a)) { o[a] ??= el.getAttribute(a); el.setAttribute(a, tr(o[a])); }
    for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim() && el.children.length < 2) { o.text ??= n.textContent; n.textContent = (/^\s/.test(o.text) ? " " : "") + tr(o.text.trim()) + (/\s$/.test(o.text) ? " " : ""); }
  }
}
function setCatalog(catalog) { CATALOG = catalog || {}; applyStaticTexts(); }
