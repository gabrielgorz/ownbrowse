"use strict";

const ptBR = {
  "Agent": "Agente",
  "Review agent command": "Revisar comando do agente",
  "Command": "Comando",
  "Working folder": "Pasta de trabalho",
  "Confirm agent command": "Confirmar comando do agente",
  "Request for the agent": "Pedido para o agente",
  "Cancel request": "Cancelar pedido",
  "Undo agent change": "Desfazer alteração do agente",
  "Agent output": "Saída do agente",
  "Changed files": "Arquivos alterados",
  "Agent action failed.": "A ação do agente falhou.",
  "No agent found.": "Nenhum agente encontrado.",
  "Waiting for agent…": "Aguardando o agente…",
  "Agent request canceled.": "Pedido ao agente cancelado.",
  "Agent change undone.": "Alteração do agente desfeita.",
  "Ownbrowse Runtime Lab": "Laboratório de runtime do Ownbrowse",
  "CEF Lab": "Lab CEF",
  "Browser views": "Vistas do navegador",
  "Tabs": "Abas",
  "Tab {0}": "Aba {0}",
  "New tab": "Nova aba",
  "New private tab": "Nova aba privada",
  "Private tab": "Aba privada",
  "Private tab {0}": "Aba privada {0}",
  "Downloads": "Downloads",
  "No downloads.": "Nenhum download.",
  "Download action failed.": "Não foi possível concluir a ação no download.",
  "Awaiting confirmation": "Aguardando confirmação",
  "In progress": "Em andamento",
  "Complete": "Concluído",
  "Canceled": "Cancelado",
  "Interrupted": "Interrompido",
  "Cancel download": "Cancelar download",
  "Permission requests": "Solicitações de permissão",
  "Permission action failed.": "Não foi possível responder à solicitação de permissão.",
  "Remember this decision": "Lembrar esta decisão",
  "Allow": "Permitir",
  "Deny": "Negar",
  "Camera": "Câmera",
  "Microphone": "Microfone",
  "Location": "Localização",
  "Notifications": "Notificações",
  "Clipboard": "Área de transferência",
  "MIDI system exclusive": "Mensagens MIDI exclusivas de sistema",
  "Close active tab": "Fechar aba ativa",
  "Reopen closed tab": "Reabrir aba fechada",
  "Page note": "Nota da página",
  "Load note for this page": "Carregar nota desta página",
  "Save note": "Salvar nota",
  "Note saved.": "Nota salva.",
  "Note action failed.": "Não foi possível concluir a ação na nota.",
  "Split": "Dividir",
  "Favorites": "Favoritos",
  "Saved spaces": "Espaços salvos",
  "Restore space tabs": "Restaurar abas do espaço",
  "Page tools": "Ferramentas da página",
  "Find in page": "Buscar na página",
  "Previous match": "Resultado anterior",
  "Next match": "Próximo resultado",
  "Page zoom": "Zoom da página",
  "Zoom out": "Diminuir zoom",
  "Reset zoom": "Redefinir zoom",
  "Zoom in": "Aumentar zoom",
  "History": "Histórico",
  "Search history": "Buscar no histórico",
  "Search": "Buscar",
  "Clear history": "Limpar histórico",
  "Clear all history": "Limpar todo o histórico",
  "No matching pages.": "Nenhuma página encontrada.",
  "History action failed.": "Não foi possível concluir a ação no histórico.",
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
  "Save current page": "Salvar página atual",
  "Folder name": "Nome da pasta",
  "New folder": "Nova pasta",
  "Move favorite": "Mover favorito",
  "Root folder": "Pasta principal",
  "Remove favorite": "Remover favorito",
  "Page address": "Endereço da página",
  "Enter a URL or search": "Digite uma URL ou faça uma busca",
  "Enter a URL or search to get started.": "Digite uma URL ou faça uma busca para começar.",
  "Settings": "Configurações",
  "Theme": "Tema",
  "Dark": "Escuro",
  "Light": "Claro",
  "System": "Sistema",
  "Tab layout": "Layout das abas",
  "Top": "Superior",
  "Language": "Idioma",
  "Automatic": "Automático",
  "Search URL (use %s for the query)": "URL de busca (use %s para o termo)",
  "Save settings": "Salvar configurações",
  "Could not load settings.": "Não foi possível carregar as configurações.",
  "Could not save settings.": "Não foi possível salvar as configurações.",
  "Save open tabs": "Salvar abas abertas",
  "Could not save open tabs.": "Não foi possível salvar as abas abertas.",
  "Local terminal": "Terminal local",
  "Basic terminal without ANSI emulation.": "Terminal básico sem emulação ANSI.",
  "Start terminal": "Iniciar terminal",
  "Close": "Fechar",
  "Terminal input": "Entrada do terminal",
  "Send": "Enviar",
  "Terminal action failed.": "Não foi possível concluir a ação no terminal.",
  "Print": "Imprimir",
  "Go": "Abrir",
  "Back": "Voltar",
  "Forward": "Avançar",
  "Reload": "Recarregar",
  "Page area": "Área da página",
  "Tab {0} is empty": "A aba {0} está vazia",
  "Select this tab to open a page here.": "Selecione esta aba para abrir uma página aqui.",
  "Page views require the experimental CEF host.": "As vistas de página exigem o host CEF experimental.",
  "CEF host not connected.": "Host CEF não conectado.",
  "Sending to CEF…": "Enviando ao CEF…",
  "The CEF host did not confirm the request.": "O host CEF não confirmou a solicitação.",
  "Enter a full HTTP(S) URL without credentials.": "Digite uma URL HTTP(S) completa e sem credenciais.",
};
let portuguese;
const tr = text => (portuguese && Object.hasOwn(ptBR, text) && ptBR[text]) || text;
const staticTexts = [];
const dynamicTexts = new WeakMap();
function localize(node, source, attribute) {
  const translate = () => {
    if (attribute) node.setAttribute(attribute, tr(source));
    else node.textContent = tr(source);
  };
  node.dataset.localized = "";
  dynamicTexts.set(node, translate);
  translate();
}
for (const node of document.querySelectorAll("[data-tr]")) {
  const source = node.textContent;
  staticTexts.push(() => { node.textContent = tr(source); });
}
for (const node of document.querySelectorAll("[aria-label], [placeholder], [title]")) {
  for (const key of ["aria-label", "placeholder", "title"]) {
    if (!node.hasAttribute(key)) continue;
    const source = node.getAttribute(key);
    staticTexts.push(() => node.setAttribute(key, tr(source)));
  }
}
function applyLanguage(language) {
  const next = language === "pt-BR" || (language === "auto" && navigator.language.toLowerCase().startsWith("pt"));
  if (portuguese === next) return false;
  portuguese = next;
  document.documentElement.lang = next ? "pt-BR" : "en";
  for (const translate of staticTexts) translate();
  for (const node of document.querySelectorAll("[data-localized]")) dynamicTexts.get(node)?.();
  return true;
}
applyLanguage("auto");

const $ = selector => document.querySelector(selector);
const form = $("#navigation");
const address = $("#address");
const tabs = $("#tabs");
const newTab = $("#new-tab");
const newPrivateTab = $("#new-private-tab");
const downloadsButton = $("#downloads");
const downloadsPanel = $("#downloads-panel");
const permissionsPanel = $("#permissions-panel");
const closeTab = $("#close-tab");
const reopenTab = $("#reopen-tab");
let noteUrl;
const maxTabs = 16;
let tabButtons = [];
const split = $("#split");
const go = $("#go");
const back = $("#back");
const forward = $("#forward");
const reload = $("#reload");
const favorites = $("#favorites");
const favoritesPanel = $("#favorites-panel");
const favoritesStatus = $("#favorites-status");
const favoritesContent = $("#favorites-content");
let favoritesSnapshot;
let favoriteBusy = false;
const sessions = $("#sessions");
const sessionsPanel = $("#sessions-panel");
const tools = $("#page-tools");
const toolsPanel = $("#page-tools-panel");
const findText = $("#page-find-text");
const status = $("#status");
const bridge = window.ownbrowse;
let state;
let busy = false;
let draft = false;
let pollTimer;
let polling = false;

const isPrivate = () => state?.private_tabs[state.tab] === true;
const canEditFavorites = () => state?.favorites_writable === true && !isPrivate();
const canSplit = () => state && state.urls.length >= 2 && (state.split || !state.private_tabs.slice(0, 2).includes(true));

function updateNavigation() {
  const current = state?.navigation[state.tab];
  back.disabled = busy || !current?.back;
  forward.disabled = busy || !current?.forward;
  reload.disabled = busy || !current;
  if (!draft && current && address.value !== current.url) address.value = current.url;
  const factor = Number.isFinite(current?.zoom) ? current.zoom : 1;
  const zoomLabel = `${Math.round(factor * 100)}%`;
  if ($("#zoom-reset").textContent !== zoomLabel) $("#zoom-reset").textContent = zoomLabel;
  tools.disabled = !state;
  $("#terminal").disabled = !state || !terminalAvailable || isPrivate();
  if (isPrivate()) hideTerminal(false);
  downloadsButton.disabled = !state;
  $("#private-indicator").hidden = !isPrivate();
  $("#history-clear").disabled = isPrivate();
  reopenTab.disabled = !state || isPrivate() || state.urls.length >= maxTabs || busy;
  $("#note-open").disabled = !current?.url || isPrivate();
  $("#note-text").disabled = !noteUrl || noteUrl !== current?.url || isPrivate();
  $("#note-save").disabled = $("#note-text").disabled;
  $("#favorite-actions").hidden = !canEditFavorites();
  $("#save-current-page").disabled = !canEditFavorites() || !current?.url || !favoritesSnapshot;
  for (const editor of document.querySelectorAll("#favorites-content .favorite-editor")) {
    editor.hidden = !canEditFavorites();
  }
  for (const selector of ["#print", "#page-find-text", "#page-find-back", "#zoom-out", "#zoom-reset", "#zoom-in"]) {
    $(selector).disabled = !current?.url;
  }
}

function updateTabActions() {
  split.setAttribute("aria-disabled", busy || !canSplit());
  newTab.setAttribute("aria-disabled", busy || !state || state.urls.length >= maxTabs);
  newPrivateTab.setAttribute("aria-disabled", busy || !state || state.urls.length >= maxTabs);
  closeTab.setAttribute("aria-disabled", busy || !state || state.urls.length <= 1);
}

function setAvailable(available) {
  for (const control of [...tabButtons, go]) {
    control.setAttribute("aria-disabled", !available);
  }
  updateTabActions();
  address.readOnly = !available;
  updateNavigation();
}

function render(next, action, languageChanged = false) {
  if (!next || typeof next.split !== "boolean"
      || !Array.isArray(next.urls) || next.urls.length < 1 || next.urls.length > maxTabs
      || !Number.isInteger(next.tab) || next.tab < 0 || next.tab >= next.urls.length
      || !next.urls.every(url => url === null || typeof url === "string")
      || !Array.isArray(next.private_tabs) || next.private_tabs.length !== next.urls.length
      || !next.private_tabs.every(value => typeof value === "boolean")
      || !Array.isArray(next.navigation) || next.navigation.length !== next.urls.length
      || !next.navigation.every(entry => typeof entry?.url === "string"
        && typeof entry.back === "boolean" && typeof entry.forward === "boolean")) {
    throw new Error("Invalid host state");
  }
  const previous = state;
  if (action === "navigate" || action === "search" || (previous && (previous.tab !== next.tab
      || previous.urls.length !== next.urls.length))) {
    draft = false;
    address.removeAttribute("aria-invalid");
  }
  if (!previous || previous.tab !== next.tab || previous.urls.length !== next.urls.length
      || previous.navigation[previous.tab].url !== next.navigation[next.tab].url
      || previous.private_tabs[previous.tab] !== next.private_tabs[next.tab]) resetPermissions();
  state = next;
  if (!previous || isPrivate() !== previous.private_tabs[previous.tab]) refreshAgentAvailability();
  updateNavigation();
  if (!isPrivate() && (!previous || previous.private_tabs[previous.tab])) readTerminal().catch(() => {});
  updateTabActions();
  const countChanged = previous?.urls.length !== state.urls.length;
  if (countChanged) {
    tabButtons = Array.from(state.urls, (_, tab) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-disabled", busy);
      button.addEventListener("click", () => request("select", { tab }));
      return button;
    });
    tabs.replaceChildren(...tabButtons);
  }
  for (const [tab, button] of tabButtons.entries()) {
    const label = tr(state.private_tabs[tab] ? "Private tab {0}" : "Tab {0}").replace("{0}", tab + 1);
    if (button.textContent !== label) button.textContent = label;
  }
  if (countChanged || previous.tab !== state.tab) {
    for (const [tab, button] of tabButtons.entries()) button.setAttribute("aria-pressed", tab === state.tab);
    tabButtons[state.tab].scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  if (!languageChanged && !countChanged && previous.tab === state.tab && previous.split === state.split
      && previous.urls.every((url, tab) => !!url === !!state.urls[tab])) return;
  favorites.disabled = false;
  sessions.disabled = false;
  split.setAttribute("aria-pressed", state.split);
  $("main").dataset.split = state.split;
  $("#offline").hidden = true;
  for (const [slot, selector] of ["#pane-first", "#pane-second"].entries()) {
    const tab = state.split ? slot : state.tab;
    $(selector).hidden = !!state.urls[tab] || slot >= (state.split ? state.urls.length : 1);
    $(`${selector} h1`).textContent = tr("Tab {0} is empty").replace("{0}", tab + 1);
    $(`${selector} p`).textContent = tr(tab === state.tab
      ? "Enter a URL or search to get started." : "Select this tab to open a page here.");
  }
}

async function request(action, payload) {
  if (busy || (!state && action !== "state")) return;
  if (typeof bridge?.request !== "function") {
    setAvailable(false);
    localize(status, "CEF host not connected.");
    return;
  }
  busy = true;
  if (["navigate", "search", "select", "new_tab", "new_private_tab", "close_tab", "split", "back", "forward", "reload"].includes(action)) {
    resetPermissions();
  }
  setAvailable(false);
  localize(status, "Sending to CEF…");
  try {
    render(await bridge.request(action, payload), action);
    localize(status, "");
  } catch {
    localize(status, "The CEF host did not confirm the request.");
  } finally {
    busy = false;
    setAvailable(!!state);
  }
}

async function pollState() {
  if (!state || busy || polling || document.hidden) return;
  const previous = state;
  polling = true;
  try {
    const next = await bridge.request("state", {});
    if (state === previous && !busy && !document.hidden) {
      render(next);
      await Promise.all([pollPermissions(), refreshDownloads(), pollTerminal(), pollAgent()]);
    }
  } catch {
    // A failed background sample leaves the last confirmed state intact.
  } finally {
    polling = false;
  }
}

function syncPolling() {
  clearInterval(pollTimer);
  if (state && !document.hidden) pollTimer = setInterval(pollState, 500);
}

document.addEventListener("visibilitychange", () => {
  syncPolling();
  return pollState();
});

for (const [action, button] of [["back", back], ["forward", forward], ["reload", reload]]) {
  button.addEventListener("click", () => {
    if (!button.disabled) return request(action, {});
  });
}

function tabAction(action, event) {
  if (!state || busy) return;
  const closing = action === "close_tab";
  if (closing ? state.urls.length <= 1 : state.urls.length >= maxTabs) return;
  event?.preventDefault();
  if (event?.repeat) return;
  return request(action, closing ? { tab: state.tab } : {});
}
newTab.addEventListener("click", () => tabAction("new_tab"));
reopenTab.addEventListener("click", () => {
  if (!reopenTab.disabled) return request("reopen_tab", {});
});
newPrivateTab.addEventListener("click", () => tabAction("new_private_tab"));
closeTab.addEventListener("click", () => tabAction("close_tab"));
split.addEventListener("click", () => {
  if (canSplit()) return request("split", { enabled: !state.split });
});
address.addEventListener("input", () => {
  draft = true;
  address.removeAttribute("aria-invalid");
  localize(status, "");
});
form.addEventListener("submit", event => {
  event.preventDefault();
  if (!state || busy) return;
  const query = address.value.trim();
  const url = webUrl(query);
  if (url) return request("navigate", { url });
  if (query && !/^[a-z][a-z\d+.-]*:/i.test(query)) return request("search", { query });
  address.setAttribute("aria-invalid", true);
  localize(status, "Enter a full HTTP(S) URL without credentials.");
  address.focus();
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
  edit.className = "favorite-editor";
  edit.hidden = !canEditFavorites();
  const summary = document.createElement("summary");
  localize(summary, "Edit favorite");
  const form = document.createElement("form");
  const title = document.createElement("input");
  title.value = entry.title ?? "";
  localize(title, "Favorite title", "aria-label");
  const icon = document.createElement("select");
  localize(icon, "Favorite icon", "aria-label");
  for (const name of ["", "bookmark", "star", "spark", "note"]) {
    const option = document.createElement("option");
    option.value = name;
    if (name) option.textContent = name;
    else localize(option, "Default icon");
    icon.append(option);
  }
  icon.value = entry.icon ?? "";
  const save = document.createElement("button");
  save.type = "submit";
  localize(save, "Save favorite");
  form.append(title, icon, save);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (save.disabled || !canEditFavorites()) return;
    save.disabled = true;
    try {
      await commitFavorite({
        op: "updateItem", url: entry.key, title: title.value, icon: icon.value || null,
      });
    } catch {
      favoritesStatus.textContent = tr("Could not save the favorite.");
    } finally {
      save.disabled = false;
    }
  });
  edit.append(summary, form);
  const move = document.createElement("select");
  localize(move, "Move favorite", "aria-label");
  const original = favoritesSnapshot.items.find(item => item.url === entry.key);
  const parent = original?.folder ?? "";
  for (const folder of [{ id: "", name: "Root folder" }, ...favoritesSnapshot.folders]) {
    const option = document.createElement("option");
    option.value = folder.id;
    if (folder.id) option.textContent = folder.name;
    else localize(option, "Root folder");
    move.append(option);
  }
  move.value = parent;
  const moveButton = document.createElement("button");
  moveButton.type = "button";
  localize(moveButton, "Move favorite");
  moveButton.addEventListener("click", () => {
    if (move.value === parent) return;
    return commitFavorite({ op: "move", node: { kind: "item", url: entry.key }, parent: move.value, index: folderSize(move.value) });
  });
  const remove = document.createElement("button");
  remove.type = "button";
  localize(remove, "Remove favorite");
  remove.addEventListener("click", () => commitFavorite({ op: "remove", node: { kind: "item", url: entry.key } }));
  edit.append(move, moveButton, remove);
  return edit;
}

function folderSize(parent) {
  return favoritesSnapshot.folders.filter(folder => folder.parent === parent).length
    + favoritesSnapshot.items.filter(item => (item.folder ?? "") === parent).length;
}

function showFavorites(snapshot) {
  favoritesSnapshot = snapshot;
  const tree = favoritesTree(snapshot);
  favoritesContent.replaceChildren(tree);
  favoritesStatus.textContent = tree.firstChild ? "" : tr("No imported favorites.");
  updateNavigation();
}

async function commitFavorite(edit) {
  if (busy || favoriteBusy || !canEditFavorites()) return false;
  favoriteBusy = true;
  try {
    showFavorites(await bridge.request("favorite_edit", edit));
    favoritesPanel.focus();
    return true;
  } catch {
    favoritesStatus.textContent = tr("Could not save the favorite.");
    return false;
  } finally {
    favoriteBusy = false;
  }
}

$("#save-current-page").addEventListener("click", () => {
  const url = state?.navigation[state.tab].url;
  if (!url || !favoritesSnapshot || !canEditFavorites()) return;
  return commitFavorite({ op: "addItem", url, title: new URL(url).hostname, t: Date.now(), parent: "", index: folderSize("") });
});
$("#favorite-new-folder").addEventListener("submit", async event => {
  event.preventDefault();
  const field = $("#favorite-folder-name");
  const name = field.value.trim();
  if (!name || !favoritesSnapshot || !canEditFavorites()) return;
  let suffix = Date.now();
  while (favoritesSnapshot.folders.some(folder => folder.id === `f${suffix}`)) suffix++;
  if (await commitFavorite({ op: "addFolder", id: `f${suffix}`, name, parent: "", index: folderSize("") })) field.value = "";
});

function closeFavorites(restoreFocus = true) {
  favoritesPanel.hidden = true;
  favorites.setAttribute("aria-expanded", false);
  if (restoreFocus) favorites.focus();
}

favorites.addEventListener("click", async () => {
  if (!state) return;
  if (!favoritesPanel.hidden) return closeFavorites();
  closeSessions(false);
  closeTools(false);
  closeDownloads(false);
  closeSettings(false);
  hideTerminal(false);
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
    showFavorites(snapshot);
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

const saveSession = $("#save-session");
async function loadSessions(action) {
  if (saveSession.disabled) return;
  const notice = $("#sessions-status");
  saveSession.disabled = true;
  notice.textContent = tr("Loading spaces…");
  try {
    const snapshot = await bridge.request(action, {});
    if (action === "save_session" && !snapshot) throw new Error("Missing saved session");
    showSessions(snapshot);
  } catch {
    notice.textContent = tr(action === "save_session" ? "Could not save open tabs." : "Could not load spaces.");
  } finally {
    saveSession.disabled = false;
  }
}

function showSessions(snapshot) {
  const content = $("#sessions-content");
  const notice = $("#sessions-status");
  if (snapshot === null) {
    content.replaceChildren();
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
      if ((space.pinnedTabs.length || space.tabs.length) && Number.isSafeInteger(space.id)) {
        const restore = document.createElement("button");
        restore.type = "button";
        restore.textContent = tr("Restore space tabs");
        restore.addEventListener("click", () => request("restore_session", { space: space.id }));
        details.append(restore);
      }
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
}

saveSession.addEventListener("click", () => {
  if (state && !busy && !sessionsPanel.hidden) return loadSessions("save_session");
});
sessions.addEventListener("click", () => {
  if (!state) return;
  if (!sessionsPanel.hidden) return closeSessions();
  closeFavorites(false);
  closeTools(false);
  closeDownloads(false);
  closeSettings(false);
  hideTerminal(false);
  sessionsPanel.hidden = false;
  sessions.setAttribute("aria-expanded", true);
  sessionsPanel.focus();
  if (!$("#sessions-content").firstChild) return loadSessions("sessions");
});

sessionsPanel.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeSessions();
  }
});

let lastFind = "";
function closeTools(restoreFocus = true) {
  if (toolsPanel.hidden) return;
  toolsPanel.hidden = true;
  tools.setAttribute("aria-expanded", false);
  lastFind = "";
  bridge.request("stop_find", {}).catch(() => {});
  if (restoreFocus) tools.focus();
}

function openTools() {
  if (tools.disabled) return;
  closeFavorites(false);
  closeSessions(false);
  closeDownloads(false);
  closeSettings(false);
  hideTerminal(false);
  toolsPanel.hidden = false;
  tools.setAttribute("aria-expanded", true);
  findText.focus();
}

tools.addEventListener("click", () => toolsPanel.hidden ? openTools() : closeTools());
function find(forward, next) {
  if (findText.disabled) return;
  const text = findText.value;
  request("find", { text, forward, next: next && lastFind === text });
  lastFind = text;
}
$("#page-find").addEventListener("submit", event => {
  event.preventDefault();
  find(true, true);
});
findText.addEventListener("input", () => { lastFind = ""; });
$("#print").addEventListener("click", async () => {
  if (busy || !state?.navigation[state.tab].url) return;
  try {
    await bridge.request("print", {});
  } catch {
    localize(status, "The CEF host did not confirm the request.");
  }
});
$("#page-find-back").addEventListener("click", () => find(false, true));
for (const [id, step] of [["out", -1], ["reset", 0], ["in", 1]]) {
  $(`#zoom-${id}`).addEventListener("click", () => request("zoom", { step }));
}
toolsPanel.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  closeTools();
});
document.addEventListener("keydown", event => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.defaultPrevented) return;
  const key = event.key.toLowerCase();
  if (event.shiftKey && key === "t" && !reopenTab.disabled) {
    event.preventDefault();
    return request("reopen_tab", {});
  }
  if (!event.shiftKey && key === "t") return tabAction("new_tab", event);
  if (!event.shiftKey && key === "w") return tabAction("close_tab", event);
  if (key === "f" && !findText.disabled) {
    event.preventDefault();
    openTools();
  }
});

let historyRequest = 0;
async function history(action, payload) {
  const id = ++historyRequest;
  const notice = $("#history-status");
  try {
    const entries = await bridge.request(action, payload);
    if (id !== historyRequest) return;
    if (!Array.isArray(entries)) throw new Error("Invalid history");
    const items = [];
    for (const entry of entries) {
      const url = webUrl(entry?.url);
      if (!url) continue;
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = entry.title?.trim() || new URL(url).hostname;
      button.addEventListener("click", () => request("navigate", { url }));
      li.append(button);
      items.push(li);
    }
    $("#history-results").replaceChildren(...items);
    notice.textContent = items.length ? "" : tr("No matching pages.");
  } catch {
    if (id === historyRequest) notice.textContent = tr("History action failed.");
  }
}
$("#history-search").addEventListener("submit", event => {
  event.preventDefault();
  history("history", { query: $("#history-query").value });
});
$("#history-clear").addEventListener("click", () => {
  if (state && !busy && !isPrivate()) return history("clear_history", {});
});

$("#note-open").addEventListener("click", async () => {
  if ($("#note-open").disabled) return;
  const tab = state.tab;
  const url = state.navigation[tab].url;
  try {
    const note = await bridge.request("note", {});
    if (state.tab !== tab || state.navigation[tab].url !== url || note.url !== url || isPrivate()) return;
    noteUrl = url;
    $("#note-text").value = note.text;
    $("#note-status").textContent = "";
    updateNavigation();
    $("#note-text").focus();
  } catch {
    $("#note-status").textContent = tr("Note action failed.");
  }
});
$("#note-save").addEventListener("click", async () => {
  if ($("#note-save").disabled) return;
  try {
    await bridge.request("set_note", { url: noteUrl, text: $("#note-text").value });
    $("#note-status").textContent = tr("Note saved.");
  } catch {
    $("#note-status").textContent = tr("Note action failed.");
  }
});

const permissionLabels = {
  camera: "Camera", microphone: "Microphone", location: "Location", notifications: "Notifications",
  clipboard: "Clipboard", midi_sysex: "MIDI system exclusive",
};
let permissionContext = 0;
let permissionRows = new Map();
let answering = false;

function resetPermissions() {
  permissionContext++;
  permissionRows.clear();
  if (!permissionsPanel.hidden) {
    permissionsPanel.hidden = true;
    $("#permission-list").replaceChildren();
  }
  $("#permission-status").textContent = "";
}

function textNode(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function actionButton(text, handler) {
  const button = document.createElement("button");
  localize(button, text);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}

async function pollPermissions() {
  if (answering || !state?.navigation[state.tab].url) return;
  const context = permissionContext;
  try {
    const prompts = await bridge.request("permissions", {});
    if (context !== permissionContext || answering || busy || document.hidden || !Array.isArray(prompts)) return;
    const valid = prompts.filter(prompt => {
      const url = webUrl(prompt?.origin);
      return url && url === prompt.origin + "/" && typeof prompt.id === "string"
        && Number.isInteger(prompt.browser) && typeof prompt.frame === "string"
        && Array.isArray(prompt.permissions) && prompt.permissions.length
        && prompt.permissions.every(kind => Object.hasOwn(permissionLabels, kind));
    });
    const keys = valid.map(prompt => JSON.stringify(prompt));
    if (keys.length === permissionRows.size && keys.every(key => permissionRows.has(key))) return;
    const rows = new Map(valid.map(({ id, browser, frame, origin, permissions, can_remember }, index) => {
      const key = keys[index];
      if (permissionRows.has(key)) return [key, permissionRows.get(key)];
      const row = document.createElement("article");
      const controls = document.createElement("div");
      controls.className = "controls";
      const remember = document.createElement("input");
      remember.type = "checkbox";
      if (can_remember === true && !isPrivate()) {
        const label = document.createElement("label");
        const caption = document.createElement("span");
        localize(caption, "Remember this decision");
        label.append(remember, caption);
        controls.append(label);
      }
      const buttons = [["Allow", "allow"], ["Deny", "deny"]].map(([label, decision]) =>
        actionButton(label, async () => {
          if (answering || busy || context !== permissionContext || !permissionRows.has(key)) return;
          answering = true;
          for (const button of buttons) button.disabled = true;
          $("#permission-status").textContent = "";
          try {
            const accepted = await bridge.request("answer_permission", {
              id, browser, frame, origin, decision,
              remember: can_remember === true && !isPrivate() && remember.checked === true,
            });
            if (accepted !== true) throw new Error("Permission not answered");
            if (context === permissionContext) {
              permissionRows.delete(key);
              $("#permission-list").replaceChildren(...permissionRows.values());
              permissionsPanel.hidden = !permissionRows.size;
            }
          } catch {
            if (context === permissionContext) $("#permission-status").textContent = tr("Permission action failed.");
          } finally {
            answering = false;
            for (const button of buttons) button.disabled = false;
          }
        }));
      controls.append(...buttons);
      row.append(textNode("strong", origin),
        textNode("p", permissions.map(kind => tr(permissionLabels[kind])).join(", ")), controls);
      return [key, row];
    }));
    permissionRows = rows;
    $("#permission-list").replaceChildren(...rows.values());
    permissionsPanel.hidden = !rows.size;
    $("#permission-status").textContent = "";
  } catch {
    // The host still validates the prompt identity if the last displayed decision is stale.
  }
}

const downloadLabels = {
  awaitingConfirmation: "Awaiting confirmation", inProgress: "In progress", complete: "Complete",
  canceled: "Canceled", interrupted: "Interrupted",
};
let downloadRead = false;
let canceling = false;
let downloadVersion = 0;
let downloadKey;

function showDownloads(entries) {
  if (!Array.isArray(entries)) throw new Error("Invalid download list");
  const key = JSON.stringify(entries);
  if (key === downloadKey) return;
  const focusedId = document.activeElement?.dataset.downloadId;
  let nextFocus;
  const rows = entries.filter(entry => Number.isInteger(entry?.id) && typeof entry.name === "string"
    && Object.hasOwn(downloadLabels, entry.status) && Number.isFinite(entry.receivedBytes)).map(entry => {
    const row = document.createElement("article");
    const bytes = Number.isFinite(entry.totalBytes) && entry.totalBytes > 0
      ? `${entry.receivedBytes} / ${entry.totalBytes} B` : `${entry.receivedBytes} B`;
    row.append(textNode("strong", entry.name), textNode("p", `${tr(downloadLabels[entry.status])} · ${bytes}`));
    if (entry.status === "inProgress" || entry.status === "awaitingConfirmation") {
      const cancel = actionButton("Cancel download", async () => {
        if (canceling || downloadsPanel.hidden || key !== downloadKey) return;
        canceling = true;
        downloadVersion++;
        cancel.disabled = true;
        try {
          const entries = await bridge.request("cancel_download", { id: entry.id });
          $("#download-status").textContent = "";
          showDownloads(entries);
        } catch {
          $("#download-status").textContent = tr("Download action failed.");
        } finally {
          canceling = false;
          cancel.disabled = false;
        }
      });
      cancel.dataset.downloadId = String(entry.id);
      if (cancel.dataset.downloadId === focusedId) nextFocus = cancel;
      row.append(cancel);
    }
    return row;
  });
  downloadKey = key;
  $("#download-list").replaceChildren(...rows);
  if (!downloadsPanel.hidden) nextFocus?.focus();
  $("#download-status").textContent = rows.length ? "" : tr("No downloads.");
}

async function refreshDownloads() {
  if (downloadsPanel.hidden || document.hidden || downloadRead || canceling) return;
  const version = downloadVersion;
  downloadRead = true;
  try {
    const entries = await bridge.request("downloads", {});
    if (!downloadsPanel.hidden && !document.hidden && version === downloadVersion) showDownloads(entries);
  } catch {
    if (version === downloadVersion && !downloadsPanel.hidden) {
      $("#download-status").textContent = tr("Download action failed.");
    }
  } finally {
    downloadRead = false;
  }
}

function closeDownloads(restoreFocus = true) {
  if (downloadsPanel.hidden) return;
  downloadVersion++;
  downloadsPanel.hidden = true;
  downloadsButton.setAttribute("aria-expanded", false);
  if (restoreFocus) downloadsButton.focus();
}

downloadsButton.addEventListener("click", () => {
  if (!state) return;
  if (!downloadsPanel.hidden) return closeDownloads();
  closeFavorites(false);
  closeSessions(false);
  closeTools(false);
  closeSettings(false);
  hideTerminal(false);
  downloadsPanel.hidden = false;
  downloadsButton.setAttribute("aria-expanded", true);
  downloadsPanel.focus();
  return refreshDownloads();
});
downloadsPanel.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  closeDownloads();
});

const settings = $("#settings");
const settingsPanel = $("#settings-panel");
const settingsFields = $("#settings-fields");
const settingsStatus = $("#settings-status");
const preferenceOptions = {
  theme: ["dark", "light", "system"],
  tab_layout: ["arc", "top"],
  language: ["auto", "en", "pt-BR"],
};
const preferenceFields = [...Object.keys(preferenceOptions), "search"];

function applyPreferences(preferences) {
  if (!preferences || typeof preferences.search !== "string"
      || !Object.entries(preferenceOptions).every(([key, values]) => values.includes(preferences[key]))) {
    throw new Error("Invalid preferences");
  }
  for (const key of preferenceFields) $(`#pref-${key}`).value = preferences[key];
  document.documentElement.dataset.theme = preferences.theme;
  const sidebar = $("#tabs-sidebar");
  const arc = preferences.tab_layout === "arc";
  if (sidebar.hidden === arc) {
    sidebar.hidden = !arc;
    if (arc) sidebar.append(tabs);
    else $("#toolbar-controls").prepend(tabs);
  }
  if (applyLanguage(preferences.language) && state) {
    render(state, undefined, true);
    $("#sessions-content").replaceChildren();
    downloadKey = undefined;
  }
}

function closeSettings(restoreFocus = true) {
  if (settingsPanel.hidden) return;
  settingsPanel.hidden = true;
  settings.setAttribute("aria-expanded", false);
  if (restoreFocus) settings.focus();
}

settings.addEventListener("click", () => {
  if (settings.disabled) return;
  if (!settingsPanel.hidden) return closeSettings();
  closeFavorites(false);
  closeSessions(false);
  closeTools(false);
  closeDownloads(false);
  hideTerminal(false);
  settingsPanel.hidden = false;
  settings.setAttribute("aria-expanded", true);
  $("#pref-theme").focus();
});
settingsPanel.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  closeSettings();
});

$("#settings-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (settingsFields.disabled || settingsPanel.hidden) return;
  const payload = Object.fromEntries(preferenceFields.map(key => [key, $(`#pref-${key}`).value]));
  settingsFields.disabled = true;
  settingsStatus.textContent = "";
  try {
    applyPreferences(await bridge.request("set_preferences", payload));
  } catch {
    settingsStatus.textContent = tr("Could not save settings.");
  } finally {
    settingsFields.disabled = false;
  }
});

async function loadPreferences() {
  try {
    applyPreferences(await bridge.request("preferences", {}));
    settingsFields.disabled = false;
  } catch {
    settingsStatus.textContent = tr("Could not load settings.");
  }
  settings.disabled = false;
}

const terminal = $("#terminal");
const terminalPanel = $("#terminal-panel");
const terminalInput = $("#terminal-input");
const terminalStart = $("#terminal-open");
const terminalStop = $("#terminal-close");
const terminalSend = $("#terminal-send");
const terminalStatus = $("#terminal-status");
let terminalAvailable = false;
let terminalRunning = false;
let terminalBusy = false;
let terminalVersion = 0;

function updateTerminalControls() {
  terminalStart.disabled = terminalBusy || terminalRunning;
  terminalStop.disabled = terminalBusy;
  terminalInput.disabled = terminalSend.disabled = terminalBusy || !terminalRunning;
}

function showTerminal(snapshot) {
  if (isPrivate()) return;
  terminalAvailable = snapshot?.available === true
    && typeof snapshot.text === "string" && typeof snapshot.running === "boolean";
  terminal.disabled = !state || !terminalAvailable || isPrivate();
  if (terminal.disabled) hideTerminal(false);
  if (terminalPanel.hidden) return;
  terminalRunning = snapshot.running;
  $("#terminal-output").textContent = snapshot.text;
  updateTerminalControls();
}

async function readTerminal() {
  const version = terminalVersion;
  const snapshot = await bridge.request("terminal_state", {});
  if (version === terminalVersion) showTerminal(snapshot);
}

function hideTerminal(restoreFocus = true) {
  if (terminalPanel.hidden) return;
  terminalPanel.hidden = true;
  terminal.setAttribute("aria-expanded", false);
  if (restoreFocus) terminal.focus();
}

async function terminalAction(action, payload = {}) {
  if (terminal.disabled || busy || terminalBusy || terminalPanel.hidden) return;
  terminalVersion++;
  terminalBusy = true;
  updateTerminalControls();
  terminalStatus.textContent = "";
  try {
    const snapshot = await bridge.request(action, payload);
    if (action === "terminal_write") terminalInput.value = "";
    if (action === "terminal_close") {
      terminalRunning = false;
      $("#terminal-output").textContent = "";
      hideTerminal();
    }
    showTerminal(snapshot);
  } catch {
    terminalStatus.textContent = tr("Terminal action failed.");
  } finally {
    terminalBusy = false;
    updateTerminalControls();
    if (action === "terminal_write" && !terminalPanel.hidden && !terminalInput.disabled) terminalInput.focus();
  }
}

terminal.addEventListener("click", () => {
  if (terminal.disabled || busy) return;
  if (!terminalPanel.hidden) return hideTerminal();
  closeFavorites(false);
  closeSessions(false);
  closeTools(false);
  closeDownloads(false);
  closeSettings(false);
  terminalPanel.hidden = false;
  terminal.setAttribute("aria-expanded", true);
  terminalStop.focus();
  return pollTerminal();
});
terminalStart.addEventListener("click", () => {
  if (!terminalStart.disabled) return terminalAction("terminal_open");
});
terminalStop.addEventListener("click", () => terminalAction("terminal_close"));
terminalPanel.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  hideTerminal();
});
$("#terminal-form").addEventListener("submit", event => {
  event.preventDefault();
  if (!terminalInput.disabled && terminalInput.value) return terminalAction("terminal_write", { text: terminalInput.value + "\n" });
});

let terminalReading = false;
async function pollTerminal() {
  if (terminalPanel.hidden || document.hidden || terminal.disabled || terminalBusy || terminalReading) return;
  terminalReading = true;
  try {
    await readTerminal();
  } catch {
    terminalStatus.textContent = tr("Terminal action failed.");
  } finally {
    terminalReading = false;
  }
}

const agentButton = $("#agent");
const agentPanel = $("#agent-panel");
const agentText = $("#agent-text");
const agentStatus = $("#agent-status");
const agentPending = new Map();
let agentEpoch = 0;
let agentSnapshot;
let agentReview;
let agentChange;

function updateAgentControls() {
  const waiting = agentPending.size > 0;
  const asking = agentPending.has("agent_ask");
  const approved = agentSnapshot?.approved === true;
  $("#agent-prepare").disabled = waiting || approved || agentSnapshot?.available !== true;
  $("#agent-review").hidden = !agentReview || approved;
  $("#agent-approve").disabled = waiting || !agentReview || approved;
  $("#agent-ask").disabled = waiting || !approved;
  $("#agent-cancel").disabled = !asking || agentPending.has("agent_cancel");
  $("#agent-undo").disabled = waiting || !agentChange;
}

function hideAgent() {
  agentPanel.hidden = true;
  agentButton.setAttribute("aria-expanded", false);
}

async function refreshAgentAvailability() {
  const epoch = ++agentEpoch;
  agentButton.hidden = agentButton.disabled = true;
  if (isPrivate()) {
    hideAgent();
    agentReview = undefined;
    updateAgentControls();
    return;
  }
  try {
    if (await bridge.request("agent_available", {}) === true && epoch === agentEpoch) {
      agentButton.hidden = agentButton.disabled = false;
    }
  } catch {
    // Older hosts do not expose the lab agent.
  }
}

function showAgentResult(action, result, epoch) {
  switch (action) {
    case "agent_state":
      agentSnapshot = result;
      if (!result?.approved && result?.available !== true) agentStatus.textContent = tr("No agent found.");
      break;
    case "agent_prepare":
      if (epoch !== agentEpoch) break;
      if (typeof result?.token !== "string" || !result.token
          || typeof result.command !== "string" || !result.command
          || typeof result.folder !== "string" || !result.folder) throw new Error("Invalid agent review");
      agentReview = result;
      $("#agent-command").textContent = result.command;
      $("#agent-folder").textContent = result.folder;
      break;
    case "agent_approve":
      if (result !== true) throw new Error("Invalid agent approval");
      agentSnapshot = { approved: true };
      break;
    case "agent_ask":
      if (result?.needsApproval === true) {
        agentSnapshot = { approved: false, available: true };
        throw new Error("Agent needs approval");
      }
      $("#agent-output").textContent = typeof result?.output === "string" ? result.output : "";
      $("#agent-diff").textContent = result?.diff ? JSON.stringify(result.diff, null, 2) : "";
      agentChange = result?.canUndo === true && typeof result.id === "string" && /^\d{10,16}$/.test(result.id)
        ? result.id : undefined;
      agentStatus.textContent = result?.cancelled ? tr("Agent request canceled.")
        : result?.failed ? tr("Agent action failed.") : "";
      break;
    case "agent_cancel":
      if (result !== true && agentPending.has("agent_ask")) throw new Error("Agent did not cancel");
      break;
    case "agent_undo":
      agentChange = undefined;
      agentStatus.textContent = tr("Agent change undone.");
      break;
  }
}

async function submitAgent(action, payload = {}) {
  if (agentButton.disabled || agentPanel.hidden || isPrivate()) return;
  if (action === "agent_cancel") {
    if ($("#agent-cancel").disabled) return;
  } else if (agentPending.size) return;
  const pending = { epoch: agentEpoch };
  agentPending.set(action, pending);
  agentStatus.textContent = action === "agent_ask" ? tr("Waiting for agent…") : "";
  updateAgentControls();
  try {
    const id = await bridge.request(action, payload);
    if (!Number.isSafeInteger(id) || id < 1) throw new Error("Invalid agent request ID");
    pending.id = id;
  } catch {
    agentPending.delete(action);
    agentStatus.textContent = tr("Agent action failed.");
    updateAgentControls();
  }
}

async function pollAgent() {
  if (agentButton.disabled || isPrivate()) return;
  await Promise.all([...agentPending].filter(([, pending]) => pending.id).map(async ([action, pending]) => {
    try {
      const reply = await bridge.request("agent_take", { id: pending.id });
      if (reply === null) return;
      agentPending.delete(action);
      if (reply?.ok !== true) throw new Error("Agent request failed");
      showAgentResult(action, reply.result, pending.epoch);
    } catch {
      if (isPrivate()) return;
      agentPending.delete(action);
      agentStatus.textContent = tr("Agent action failed.");
    } finally {
      updateAgentControls();
    }
  }));
}

agentButton.addEventListener("click", () => {
  if (agentButton.disabled || isPrivate()) return;
  if (!agentPanel.hidden) return hideAgent();
  agentPanel.hidden = false;
  agentButton.setAttribute("aria-expanded", true);
  agentText.focus();
  return submitAgent("agent_state");
});
agentPanel.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  hideAgent();
  agentButton.focus();
});
$("#agent-prepare").addEventListener("click", () => {
  if ($("#agent-prepare").disabled) return;
  agentReview = undefined;
  return submitAgent("agent_prepare");
});
$("#agent-approve").addEventListener("click", () => {
  if ($("#agent-approve").disabled) return;
  const { token } = agentReview;
  agentReview = undefined;
  return submitAgent("agent_approve", { token });
});
$("#agent-form").addEventListener("submit", event => {
  event.preventDefault();
  if ($("#agent-ask").disabled || !agentText.value?.trim()) return;
  return submitAgent("agent_ask", { text: agentText.value });
});
$("#agent-cancel").addEventListener("click", () => submitAgent("agent_cancel"));
$("#agent-undo").addEventListener("click", () => {
  if (!$("#agent-undo").disabled) return submitAgent("agent_undo", { change: agentChange });
});

request("state", {}).then(() => {
  syncPolling();
  if (state) loadPreferences();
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
