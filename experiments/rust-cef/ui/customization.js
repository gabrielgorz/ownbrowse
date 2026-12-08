"use strict";
(() => {
  const section = document.querySelector("#customization");
  if (!section || !window.ownbrowse) return;
  const get = id => document.getElementById(id);
  const toolbar = get("toolbar-controls");
  const original = Array.from(toolbar.children);
  const editor = get("custom-css");
  const sheet = new CSSStyleSheet();
  let queue = Promise.resolve(), pending = 0, draft = false, previous = "", layoutKey, appliedCss;
  const slot = get("custom-navigation");
  let revision, frame, inFlight = 0;
  function displayClone(next) {
    if (revision === next) return;
    revision = next;
    frame?.remove(); frame = undefined;
    get("navigation").hidden = Boolean(next);
    slot.hidden = !next;
    if (next) {
      frame = document.createElement("iframe");
      frame.title = tr("Custom navigation");
      frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
      frame.referrerPolicy = "no-referrer";
      frame.src = "ownbrowse://interface/" + next + "/index.html";
      slot.append(frame);
    }
  }
  window.addEventListener("message", async event => {
    const sender = frame?.contentWindow;
    const data = event.data;
    if (!sender || event.source !== sender || event.origin !== "ownbrowse://interface" || !get("private-indicator").hidden
        || data?.type !== "ownbrowse-nav" || !Number.isSafeInteger(data.id) || data.id < 1) return;
    const result = {type:"ownbrowse-nav-result", id:data.id, ok:false};
    const req = data.request;
    let allowed;
    if (req && typeof req === "object") {
      const keys = Object.keys(req);
      if (keys.length === 1 && ["state","back","forward","reload","new_tab","close"].includes(req.op)) allowed = {op:req.op};
      if (keys.length === 2 && req.op === "select" && Number.isSafeInteger(req.tab) && req.tab >= 0) allowed = {op:req.op,tab:req.tab};
      if (keys.length === 2 && req.op === "navigate" && typeof req.url === "string" && req.url.length <= 4096) allowed = {op:req.op,url:req.url};
    }
    if (inFlight < 8 && allowed) {
      inFlight++;
      try {
        const state = await window.ownbrowse.request("clone_control", allowed);
        if (Number.isSafeInteger(state?.count) && Number.isSafeInteger(state?.tab)) {
          result.state = {count:state.count, tab:state.tab}; result.ok = true;
        }
      } catch {} finally { inFlight--; }
    }
    if (sender === frame?.contentWindow) sender.postMessage(result, "ownbrowse://interface");
  });
  function privacy() {
    const privateSpace = !get("private-indicator").hidden;
    section.hidden = privateSpace;
    if (privateSpace) displayClone(null);
    return privateSpace;
  }
  new MutationObserver(privacy).observe(get("private-indicator"), {attributes:true, attributeFilter:["hidden"]});
  let prefsKey, factory;
  function apply(next) {
    if (document.documentElement.dataset.recovering === "true") return;
    if (next.preferences && prefsKey !== JSON.stringify(next.preferences)) {
      prefsKey = JSON.stringify(next.preferences);
      applyPreferences(next.preferences);
    }
    if (factory !== next.factory) {
      if (factory !== undefined) void refreshPluginThemes();
      factory = next.factory;
    }
    get("custom-factory").checked = factory;
    displayClone(next.factory ? null : next.revision);
    if (!draft) { editor.value = next.css; previous = next.css; }
    const css = !next.factory && next.applyCss ? next.css : "";
    if (css !== appliedCss) {
      sheet.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter(s => s !== sheet), sheet];
      appliedCss = css;
    }
    const order = next.factory ? [] : next.layout?.toolbar || [];
    const key = JSON.stringify(order);
    if (key !== layoutKey) {
      const ordered = order.map(id => original.find(n => n.id === id)).filter(Boolean);
      for (const el of [...ordered, ...original.filter(el => !ordered.includes(el))]) {
        if (el.parentElement === toolbar) toolbar.append(el);
      }
      layoutKey = key;
    }
    get("custom-folder").textContent = next.folder;
    get("custom-clone").disabled = Boolean(next.layout);
    get("custom-undo").hidden = !next.backup;
    get("custom-status").textContent = next.invalid ? tr("Check the interface files. Factory controls are available.")
      : next.backup ? tr("Customization backup") + " · " + next.backup : "";
  }
  function action(op, fields = {}) {
    if ((pending && op === "state") || document.hidden || privacy()) return;
    pending++;
    queue = queue.then(async () => {
      try {
        const next = await window.ownbrowse.request("customize", {op, ...fields});
        if (privacy()) return;
        if (op !== "state") draft = false;
        apply(next);
      } catch {
        if (op !== "state") get("custom-status").textContent = tr("Could not apply customization. Check the files and reload your changes.");
      } finally { pending--; }
    });
    return queue;
  }
  editor.addEventListener("input", () => { draft = true; });
  get("custom-reload").onclick = () => { draft = false; return action("state"); };
  get("custom-save").onclick = () => action("save", {css:editor.value, previous});
  get("custom-reveal").onclick = () => action("reveal");
  get("custom-clone").onclick = () => action("clone");
  get("custom-reset").onclick = () => { get("custom-confirm").hidden = false; get("custom-cancel").focus(); };
  function finishConfirmation(op) {
    get("custom-confirm").hidden = true;
    if (document.documentElement.dataset.recovering === "true") {
      delete document.documentElement.dataset.recovering;
      void refreshPluginThemes();
      return action(op || "state");
    }
    if (op) return action(op);
  }
  get("custom-cancel").onclick = () => finishConfirmation();
  get("custom-restore").onclick = () => finishConfirmation("reset");
  get("custom-factory").onchange = () => action("factory", {enabled:get("custom-factory").checked});
  get("custom-undo").onclick = () => action("undo");
  function recovery() {
    if (privacy()) return;
    document.documentElement.dataset.recovering = "true";
    replacePluginThemes([]);
    displayClone(null);
    sheet.replaceSync("");
    appliedCss = "";
    if (get("settings-panel").hidden) get("settings").click();
    section.open = true;
    get("custom-reset").click();
  }
  document.addEventListener("ownbrowse-recover-interface", recovery);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && event.ctrlKey && event.altKey && event.shiftKey) {
      event.preventDefault(); recovery();
    }
  });
  void action("state");
  setInterval(() => { if (get("custom-confirm").hidden) void action("state"); }, 750);
})();
