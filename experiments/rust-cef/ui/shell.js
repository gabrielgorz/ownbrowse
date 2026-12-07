"use strict";

const ptBR = {
  "Ownbrowse Runtime Lab": "Laboratório de runtime do Ownbrowse",
  "CEF Lab": "Lab CEF",
  "Browser views": "Vistas do navegador",
  "Tab 1": "Aba 1",
  "Tab 2": "Aba 2",
  "Split": "Dividir",
  "Favorites": "Favoritos",
  "Saved spaces": "Espaços salvos",
  "Loading spaces…": "Carregando espaços…",
  "No imported spaces.": "Nenhum espaço importado.",
  "Could not load spaces.": "Não foi possível carregar os espaços.",
  "Pinned tabs": "Abas fixadas",
  "Loading favorites…": "Carregando favoritos…",
  "No imported favorites.": "Nenhum favorito importado.",
  "Could not load favorites.": "Não foi possível carregar os favoritos.",
  "Edit favorite": "Editar favorito",
  "Favorite title": "Título do favorito",
  "Favorite icon": "Ícone do favorito",
  "Default icon": "Ícone padrão",
  "Save favorite": "Salvar favorito",
  "Could not save the favorite.": "Não foi possível salvar o favorito.",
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
const favorites = $("#favorites");
const favoritesPanel = $("#favorites-panel");
const favoritesStatus = $("#favorites-status");
const favoritesContent = $("#favorites-content");
const sessions = $("#sessions");
const sessionsPanel = $("#sessions-panel");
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
  favorites.disabled = false;
  sessions.disabled = false;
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
  const url = webUrl(address.value.trim());
  if (!url) {
    address.setAttribute("aria-invalid", true);
    status.textContent = tr("Enter a full HTTP(S) URL without credentials.");
    address.focus();
    return;
  }
  return request("navigate", { url });
});

function webUrl(input) {
  if (typeof input !== "string" || !/^https?:\/\//i.test(input)) return;
  try {
    const url = new URL(input);
    if (!url.username && !url.password) return url.href;
  } catch {}
}

function favoritesTree(snapshot) {
  if (snapshot?.format !== "ownbrowse-cef-favorites-v1"
      || !Array.isArray(snapshot.folders) || !Array.isArray(snapshot.items)) {
    throw new Error("Invalid favorites snapshot");
  }
  const groups = new Map();
  function add(parent, entry) {
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push(entry);
  }
  for (const folder of snapshot.folders) {
    if (typeof folder?.id === "string" && typeof folder.name === "string") {
      add(folder.parent, folder);
    }
  }
  for (const item of snapshot.items) {
    const url = webUrl(item?.url);
    if (url) add(item.folder ?? "", { url, key: item.url, title: item.title, order: item.order, icon: item.icon });
  }
  function list(parent, depth) {
    const ul = document.createElement("ul");
    for (const entry of (groups.get(parent) ?? []).sort(
      (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity),
    )) {
      const li = document.createElement("li");
      if (entry.id) {
        if (depth === 8) continue; // Matches the importer's maximum folder depth.
        const folder = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = entry.name;
        folder.append(summary, list(entry.id, depth + 1));
        li.append(folder);
      } else {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = (typeof entry.title === "string" && entry.title.trim()) || new URL(entry.url).hostname;
        if (["bookmark", "star", "spark", "note"].includes(entry.icon)) button.dataset.icon = entry.icon;
        button.addEventListener("click", () => request("navigate", { url: entry.url }));
        li.append(button);
        if (state.favorites_writable === true) li.append(favoriteEditor(entry));
      }
      ul.append(li);
    }
    return ul;
  }
  return list("", 0);
}

function favoriteEditor(entry) {
  const edit = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = tr("Edit favorite");
  const form = document.createElement("form");
  const title = document.createElement("input");
  title.value = entry.title ?? "";
  title.setAttribute("aria-label", tr("Favorite title"));
  const icon = document.createElement("select");
  icon.setAttribute("aria-label", tr("Favorite icon"));
  for (const name of ["", "bookmark", "star", "spark", "note"]) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name || tr("Default icon");
    icon.append(option);
  }
  icon.value = entry.icon ?? "";
  const save = document.createElement("button");
  save.type = "submit";
  save.textContent = tr("Save favorite");
  form.append(title, icon, save);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    try {
      const next = await bridge.request("favorite_edit", {
        op: "updateItem", url: entry.key, title: title.value, icon: icon.value || null,
      });
      favoritesContent.replaceChildren(favoritesTree(next));
      favoritesPanel.focus();
      favoritesStatus.textContent = "";
    } catch {
      favoritesStatus.textContent = tr("Could not save the favorite.");
    } finally {
      save.disabled = false;
    }
  });
  edit.append(summary, form);
  return edit;
}

function closeFavorites(restoreFocus = true) {
  favoritesPanel.hidden = true;
  favorites.setAttribute("aria-expanded", false);
  if (restoreFocus) favorites.focus();
}

favorites.addEventListener("click", async () => {
  if (!state) return;
  if (!favoritesPanel.hidden) return closeFavorites();
  closeSessions(false);
  favoritesPanel.hidden = false;
  favorites.setAttribute("aria-expanded", true);
  favoritesPanel.focus();
  if (favoritesContent.firstChild) return;
  favoritesStatus.textContent = tr("Loading favorites…");
  try {
    const snapshot = await bridge.request("favorites", {});
    if (snapshot === null) {
      favoritesStatus.textContent = tr("No imported favorites.");
      return;
    }
    const tree = favoritesTree(snapshot);
    favoritesContent.replaceChildren(tree);
    favoritesStatus.textContent = tree.firstChild ? "" : tr("No imported favorites.");
  } catch {
    favoritesStatus.textContent = tr("Could not load favorites.");
  }
});

favoritesPanel.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeFavorites();
  }
});

function closeSessions(restoreFocus = true) {
  sessionsPanel.hidden = true;
  sessions.setAttribute("aria-expanded", false);
  if (restoreFocus) sessions.focus();
}

sessions.addEventListener("click", async () => {
  if (!state) return;
  if (!sessionsPanel.hidden) return closeSessions();
  closeFavorites(false);
  sessionsPanel.hidden = false;
  sessions.setAttribute("aria-expanded", true);
  sessionsPanel.focus();
  const content = $("#sessions-content");
  if (content.firstChild) return;
  const notice = $("#sessions-status");
  notice.textContent = tr("Loading spaces…");
  try {
    const snapshot = await bridge.request("sessions", {});
    if (snapshot === null) {
      notice.textContent = tr("No imported spaces.");
      return;
    }
    if (snapshot?.format !== "ownbrowse-cef-session-v1" || !Array.isArray(snapshot.spaces)) throw new Error("Invalid session");
    const spaces = snapshot.spaces.map(space => {
      const details = document.createElement("details");
      const name = document.createElement("summary");
      name.textContent = space.name;
      details.open = space.id === snapshot.activeSpace;
      details.append(name);
      for (const [tabs, pinned] of [[space.pinnedTabs, true], [space.tabs, false]]) {
        if (pinned && tabs.length) {
          const label = document.createElement("p");
          label.textContent = tr("Pinned tabs");
          details.append(label);
        }
        for (const tab of tabs) {
          const url = webUrl(tab.url);
          if (!url) continue;
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = tab.title?.trim() || new URL(url).hostname;
          button.addEventListener("click", () => request("navigate", { url }));
          details.append(button);
        }
      }
      return details;
    });
    content.replaceChildren(...spaces);
    notice.textContent = spaces.length ? "" : tr("No imported spaces.");
  } catch {
    notice.textContent = tr("Could not load spaces.");
  }
});

sessionsPanel.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeSessions();
  }
});

request("state", {}).then(() => {
  if (!state || typeof ResizeObserver !== "function") return;
  const page = $("main");
  let previous;
  new ResizeObserver(() => {
    const { x, y, width, height } = page.getBoundingClientRect();
    const area = { x, y, width, height };
    const key = JSON.stringify(area);
    if (key === previous) return;
    previous = key;
    // Geometry reports must not replace a pending address draft or tab response.
    bridge.request("area", area).catch(() => {
      if (previous === key) previous = undefined;
    });
  }).observe(page);
});
