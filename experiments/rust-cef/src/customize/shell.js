"use strict";
const form = document.querySelector("form");
const tabs = document.querySelector("select");
const pt = navigator.language.toLowerCase().startsWith("pt");
const names = {"Back":"Voltar","Forward":"Avançar","Reload":"Recarregar","Page address":"Endereço da página",
  "Go":"Ir","Tabs":"Abas","New tab":"Nova aba","Close active tab":"Fechar aba ativa"};
if (pt) for (const el of document.querySelectorAll("[aria-label]")) el.ariaLabel = names[el.ariaLabel] || el.ariaLabel;
async function run(op, fields) {
  try {
    const state = await window.ownbrowseNav.request(op, fields);
    tabs.replaceChildren(...Array.from({length:state.count}, (_, i) => new Option((pt ? "Aba " : "Tab ") + (i + 1), i)));
    tabs.value = String(state.tab);
  } catch { /* The factory toolbar remains available when the active space changes. */ }
}
form.addEventListener("submit", event => { event.preventDefault(); void run("navigate", {url:form.elements.address.value}); });
form.addEventListener("click", event => { if (event.target.dataset.op) void run(event.target.dataset.op); });
tabs.onchange = () => run("select", {tab:Number(tabs.value)});
void run("state");
