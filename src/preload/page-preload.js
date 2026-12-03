// The only code of the browser that runs next to a site. It runs in the isolated world: the page cannot see it, call it or read what it holds, and it exposes NOTHING to the page.
// It reports (1) a submitted login form and (2) whether a login form is on screen. It fills only when the main process sends "pw-fill", which happens only after the person clicks in the interface.
// Main works out the origin itself from the frame that sent the message; nothing here is trusted for that.
const { ipcRenderer } = require("electron");

const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
const visiblePasswords = root => [...root.querySelectorAll("input[type=password]")].filter(visible);
// A login form has exactly one visible password field (two = sign-up or change-password). The username is the closest visible text-like field before it, chosen by position, never by its name.
function loginOf(form) {
  const pw = visiblePasswords(form); if (pw.length !== 1) return null;
  const fields = [...form.querySelectorAll("input")], at = fields.indexOf(pw[0]);
  const user = fields.slice(0, at).reverse().find(i => /^(text|email|tel|)$/i.test(i.getAttribute("type") || "") && visible(i));
  return { pw: pw[0], user };
}
const loginForms = () => [...document.forms].map(loginOf).filter(Boolean);

let lastSent = "";
function capture(form) {
  const l = form instanceof HTMLFormElement && loginOf(form); if (!l || !l.pw.value) return;
  const msg = JSON.stringify({ username: l.user ? l.user.value : "", password: l.pw.value });
  if (msg === lastSent) return; lastSent = msg;   // a click and the submit that follows are one login
  ipcRenderer.send("pw-submit", JSON.parse(msg)); setTimeout(() => { lastSent = ""; }, 1000);
}
document.addEventListener("submit", e => capture(e.target), true);
document.addEventListener("click", e => {   // forms submitted by a script after a click: the submit event may never fire
  const b = e.target instanceof Element && e.target.closest("button, input[type=submit]");
  if (b && b.form && (b.type === "submit" || (b.tagName === "BUTTON" && !b.getAttribute("type")))) capture(b.form);
}, true);

let reported = null;
function report() { const now = loginForms().length > 0; if (now !== reported) { reported = now; ipcRenderer.send("pw-form", now); } }
let timer;
const later = () => { clearTimeout(timer); timer = setTimeout(report, 300); };
addEventListener("DOMContentLoaded", () => { report(); new MutationObserver(later).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["type", "style", "class", "hidden"] }); });

// The native setter + input/change events: frameworks (React, Vue) only notice a value changed this way.
const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
ipcRenderer.on("pw-fill", (_e, login) => {
  const l = loginForms()[0]; if (!l || !login || typeof login.password !== "string") return;
  if (l.user && typeof login.username === "string") set(l.user, login.username);
  set(l.pw, login.password);
});
