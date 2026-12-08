"use strict";
(() => {
  const parentOrigin = "ownbrowse://shell";
  const waiting = new Map();
  let next = 0;
  window.addEventListener("message", event => {
    if (event.source !== parent || event.origin !== parentOrigin || event.data?.type !== "ownbrowse-nav-result") return;
    const entry = waiting.get(event.data.id);
    if (!entry) return;
    waiting.delete(event.data.id);
    entry(event.data);
  });
  Object.defineProperty(window, "ownbrowseNav", {value:Object.freeze({
    request(op, fields = {}) {
      if (waiting.size >= 8) return Promise.reject(new Error("Busy"));
      const id = ++next;
      return new Promise((resolve, reject) => {
        waiting.set(id, result => result.ok ? resolve(result.state) : reject(new Error("Unavailable")));
        parent.postMessage({type:"ownbrowse-nav", id, request:{...fields, op}}, parentOrigin);
      });
    }
  })});
})();
