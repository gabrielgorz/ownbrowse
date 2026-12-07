"use strict";

const ptBR = {
  "Ownbrowse Runtime Lab": "Laboratório de runtime do Ownbrowse",
  "CEF Lab": "Lab CEF",
  "Browser views": "Vistas do navegador",
  "Tab 1": "Aba 1",
  "Tab 2": "Aba 2",
  "Split": "Dividir",
  "Page address": "Endereço da página",
  "Enter an HTTP(S) URL": "Digite uma URL HTTP(S)",
  "Go": "Abrir",
  "Connecting to CEF…": "Conectando ao CEF…",
  "Page area": "Área da página",
  "Tab 1 is empty": "A aba 1 está vazia",
  "Tab 2 is empty": "A aba 2 está vazia",
  "Enter an HTTP(S) URL to open a page.": "Digite uma URL HTTP(S) para abrir uma página.",
  "Select this tab to open a page here.": "Selecione esta aba para abrir uma página aqui.",
  "Page views require the experimental CEF host.": "As vistas de página exigem o host CEF experimental.",
  "CEF host not connected.": "Host CEF não conectado.",
  "Sending to CEF…": "Enviando ao CEF…",
  "The CEF host did not confirm the request.": "O host CEF não confirmou a solicitação.",
  "Enter a full HTTP(S) URL without credentials.": "Digite uma URL HTTP(S) completa e sem credenciais.",
  "Last requested URL": "Última URL solicitada",
};
const portuguese = navigator.language.toLowerCase().startsWith("pt");
const tr = text => (portuguese && ptBR[text]) || text;
if (portuguese) {
  document.documentElement.lang = "pt-BR";
  for (const node of document.querySelectorAll("[data-tr]")) node.textContent = tr(node.textContent);
  for (const node of document.querySelectorAll("[aria-label], [placeholder]")) {
    for (const key of ["aria-label", "placeholder"]) {
      if (node.hasAttribute(key)) node.setAttribute(key, tr(node.getAttribute(key)));
    }
  }
}

const $ = selector => document.querySelector(selector);
const form = $("#navigation");
const address = $("#address");
const first = $("#first");
const second = $("#second");
const split = $("#split");
const go = $("#go");
const status = $("#status");
const bridge = window.ownbrowse;
let state;
let busy = false;

function setAvailable(available) {
  for (const control of [first, second, split, go]) {
    control.setAttribute("aria-disabled", !available);
  }
  address.readOnly = !available;
}

function render(next) {
  if (!next || ![0, 1].includes(next.tab) || typeof next.split !== "boolean"
      || !Array.isArray(next.urls) || next.urls.length !== 2
      || !next.urls.every(url => url === null || typeof url === "string")) {
    throw new Error("Invalid host state");
  }
  state = next;
  address.value = state.urls[state.tab] ?? "";
  address.removeAttribute("aria-invalid");
  first.setAttribute("aria-pressed", state.tab === 0);
  second.setAttribute("aria-pressed", state.tab === 1);
  split.setAttribute("aria-pressed", state.split);
  $("main").dataset.split = state.split;
  $("#offline").hidden = true;
  $("#pane-first").hidden = !!state.urls[0] || (!state.split && state.tab !== 0);
  $("#pane-second").hidden = !!state.urls[1] || (!state.split && state.tab !== 1);
  for (const [tab, selector] of ["#pane-first p", "#pane-second p"].entries()) {
    $(selector).textContent = tr(tab === state.tab
      ? "Enter an HTTP(S) URL to open a page." : "Select this tab to open a page here.");
  }
}

async function request(action, payload) {
  if (busy || (!state && action !== "state")) return;
  if (typeof bridge?.request !== "function") {
    setAvailable(false);
    status.textContent = tr("CEF host not connected.");
    return;
  }
  busy = true;
  setAvailable(false);
  status.textContent = tr("Sending to CEF…");
  try {
    render(await bridge.request(action, payload));
    status.textContent = state.urls[state.tab] ? tr("Last requested URL") : "";
  } catch {
    status.textContent = tr("The CEF host did not confirm the request.");
  } finally {
    busy = false;
    setAvailable(!!state);
  }
}

first.addEventListener("click", () => request("select", { tab: 0 }));
second.addEventListener("click", () => request("select", { tab: 1 }));
split.addEventListener("click", () => {
  if (state) return request("split", { enabled: !state.split });
});
address.addEventListener("input", () => {
  address.removeAttribute("aria-invalid");
  status.textContent = "";
});
form.addEventListener("submit", event => {
  event.preventDefault();
  if (!state || busy) return;
  const input = address.value.trim();
  let url;
  try {
    url = new URL(input);
  } catch {}
  if (!/^https?:\/\//i.test(input) || !url || url.username || url.password) {
    address.setAttribute("aria-invalid", true);
    status.textContent = tr("Enter a full HTTP(S) URL without credentials.");
    address.focus();
    return;
  }
  return request("navigate", { url: url.href });
});

request("state", {});
