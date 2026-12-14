// Browser interface. Talks to the main process only through `window.nav` (preload.js). No innerHTML: DOM only.
const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...children) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes("-") ? e.setAttribute(k, v) : (e[k] = v);   // data-* and aria-* are ATTRIBUTES; the rest, properties
  e.append(...children.filter(Boolean)); return e;
};
const SVG = "http://www.w3.org/2000/svg";
const ICONS = { back: "M15 5l-7 7 7 7", forward: "M9 5l7 7-7 7", reload: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5", plus: "M12 5v14M5 12h14", pencil: "m4 16-1 5 5-1L20 8l-4-4L4 16zm10-10 4 4", trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7", close: "M6 6l12 12M18 6L6 18",
  bookmark: "M6 4h12v17l-6-4-6 4z", folderClosed: "M3 7V5h6l2 2h10v13H3z", folderOpen: "M3 19V5h6l2 2h9v4M3 19l3-8h16l-3 8z",
  sidebar: "M4 5h16v14H4zM9 5v14", note: "M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7", pin: "M12 17v5M8 3h8l-1 6 3 4H6l3-4z", padlock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z", search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3", space: "M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4", clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z", download: "M12 4v12M7 11l5 5 5-5M5 20h14", up: "M6 15l6-6 6 6", down: "M6 9l6 6 6-6", terminal: "M4 5h16v14H4zM7 9l3 3-3 3M12 15h5", gear: "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM19.4 13a7.6 7.6 0 0 0 0-2l2-1.5-2-3.4-2.3.9a7.6 7.6 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.6 7.6 0 0 0-1.7 1l-2.3-.9-2 3.4 2 1.5a7.6 7.6 0 0 0 0 2l-2 1.5 2 3.4 2.3-.9a7.6 7.6 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.6 7.6 0 0 0 1.7-1l2.3.9 2-3.4z", spark: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 17l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z", star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" };
const icon = name => { const s = document.createElementNS(SVG, "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); const p = document.createElementNS(SVG, "path"); p.setAttribute("d", ICONS[name]); s.append(p); return s; };
let E = { tabs: [], active: null, space: null, spaces: [] };   // last state coming from the main process

const domain = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
function favicon(a) {   // the site's icon; without it, a little dot with the initial
  if (a.kind === "panel") return el("span", { className: "favicon terminal-icon" }, icon("space"));   // plugin panel: its own icon
  if (a.kind === "home") return el("span", { className: "favicon terminal-icon" }, icon("spark"));
  if (a.kind === "library") return el("span", { className: "favicon terminal-icon" }, icon(a.url === "ownbrowse:history" ? "clock" : a.url === "ownbrowse:downloads" ? "download" : "star"));
  if (a.kind === "terminal") return el("span", { className: "favicon terminal-icon" }, icon("terminal"));   // terminal tab: its own icon, never what the program asks for
  if ((a.favicon || "").startsWith("data:image/")) { const i = el("img", { className: "favicon", src: a.favicon, alt: "" }); i.onerror = () => i.replaceWith(initial(a)); return i; }
  return initial(a);
}
const initial = a => el("span", { className: "favicon", textContent: (domain(a.url) || a.title || "?")[0].toUpperCase() });

let dragging = null, deferred = null;   // id of the tab being dragged; state that arrived during the drag (rebuilding the DOM would cancel the drag)
const clearDrag = () => { dragging = null; document.body.classList.remove("dragging"); document.querySelectorAll(".drop-target").forEach(x => x.classList.remove("drop-target")); if (deferred) { const e = deferred; deferred = null; render(e); } };
function draggable(elem, a, pinned) {
  elem.draggable = true;
  elem.addEventListener("dragstart", ev => { dragging = a.id; document.body.classList.add("dragging"); ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", String(a.id)); });
  elem.addEventListener("dragend", clearDrag);
  elem.addEventListener("dragover", ev => { if (dragging === null || dragging === a.id) return; ev.preventDefault(); ev.stopPropagation(); elem.classList.add("drop-target"); });
  elem.addEventListener("dragleave", () => elem.classList.remove("drop-target"));
  elem.addEventListener("drop", ev => { ev.preventDefault(); ev.stopPropagation(); const id = dragging; clearDrag(); if (id !== null && id !== a.id) nav.reorderTab(id, a.id, pinned); });   // drop on a tab: goes before it, and into its group
}
for (const [selected, pinned] of [["#favorites", true], ["#tabs", false]]) {   // drop on the empty area: goes to the end of the group
  $(selected).addEventListener("dragover", ev => { if (dragging !== null) ev.preventDefault(); });
  $(selected).addEventListener("drop", ev => { ev.preventDefault(); const id = dragging; clearDrag(); if (id !== null) nav.reorderTab(id, null, pinned); });
}
function canFloat(tab, space) {
  return !space?.private && tab?.kind === "page" && !tab.sleeping && !tab.failure && /^https?:\/\//i.test(tab.url);
}
function render(e) {
  const changedTab = E.active !== e.active;
  E = e;
  refreshPageAssistant(changedTab);
  for (const id of ["#back", "#back2", "#back-collapsed"]) $(id).disabled = !e.canGoBack;
  for (const id of ["#forward", "#forward2", "#forward-collapsed"]) $(id).disabled = !e.canGoForward;
  if (dragging !== null) { deferred = e; return; }
  if (searchTabOf !== null && searchTabOf !== e.active && !$("#find-bar").hidden) closeSearch();
  searchTabOf = e.active;
  const space = e.spaces.find(x => x.id === e.space) || e.spaces[0];
  if (space) document.documentElement.style.setProperty("--space-color", space.color);
  const inSpace = e.tabs.filter(a => a.space === e.space);
  const currentTab = e.tabs.find(a => a.id === e.active);

  const content = $("#content");
  const panes = e.splitView?.includes(e.active) ? e.splitView : [e.active];
  content.classList.toggle("split-content", panes.length === 2);
  panes.forEach((id, index) => {
    const failure = e.tabs.find(a => a.id === id)?.failure;
    const old = content.querySelector(`[data-recovery-pane="${index}"]`);
    if (failure && old?.dataset.tab === String(id) && old.dataset.failure === failure) return;
    old?.remove();
    if (failure) content.append(el("section", { className: "page-recovery", "data-recovery-pane": index, "data-tab": id, "data-failure": failure },
      el("div", {}, el("p", { role: "status", textContent: failure === "crash" ? tr("The page stopped running.") : tr("This page could not load.") }),
        el("button", { textContent: tr("Retry page"), onclick: () => nav.retryPage(id) }))));
  });
  if (panes.length === 1) content.querySelector('[data-recovery-pane="1"]')?.remove();

  const floatingStatus = content.querySelector("#floating-status");
  if (e.floating !== e.active) floatingStatus?.remove();
  else if (!floatingStatus && e.floating != null) content.append(el("section", { className: "page-recovery", id: "floating-status" },
    el("button", { textContent: tr("Focus floating window"), onclick: () => nav.selectTab(E.floating) })));

  // current address (the "pill"): only the domain, like in Arc; clicking opens the command bar
  for (const id of ["#pill", "#pill2"]) {
    const isTerm = currentTab?.kind === "terminal" || currentTab?.kind === "panel" || currentTab?.kind === "home" || currentTab?.kind === "library";
    const t = currentTab?.kind === "home" || currentTab?.kind === "library" ? currentTab.title : currentTab?.kind === "panel" ? tr("Panel · {0}", currentTab.title) : isTerm ? `Terminal: ${currentTab.title}` : currentTab && currentTab.url !== "about:blank" ? domain(currentTab.url) || currentTab.url : tr("Search or type an address");
    $(id).replaceChildren(icon(isTerm ? "terminal" : currentTab?.url.startsWith("https:") ? "padlock" : "search"), el("span", { className: "pill-text" + (isTerm || (currentTab && currentTab.url !== "about:blank") ? "" : " empty"), textContent: t }));
    $(id).title = currentTab?.url || "";
  }
  for (const id of ["#star", "#star2"]) { $(id).classList.toggle("bookmarked", !!currentTab?.isBookmarked); const isSite = !currentTab || (currentTab.kind || "page") === "page"; $(id).disabled = !isSite; $(id).title = !isSite ? tr("Only web pages can be bookmarked") : currentTab?.isBookmarked ? tr("Remove from bookmarks") : tr("Bookmark this page"); }
  // #favorites is the legacy clone/style selector for pinned tabs.
  const withDrag = (elem, a, pinned) => { draggable(elem, a, pinned); return elem; };
  $("#favorites").replaceChildren(...inSpace.filter(a => a.pinned).map(a => withDrag(el("button", { "data-id": a.id, className: "fav" + (a.id === e.active ? " active" : "") + (a.sleeping ? " sleeping" : ""), title: a.title || a.url,
    onclick: () => nav.selectTab(a.id), oncontextmenu: ev => { ev.preventDefault(); nav.pin(a.id); } }, favicon(a), el("span", { className: "fav-title", textContent: a.title || a.url }), a.loading && el("span", { className: "spin" })), a, true)));
  // the space's loose tabs
  const lines = inSpace.filter(a => !a.pinned).map(a => withDrag(el("div", { "data-id": a.id, className: "tab" + (a.id === e.active ? " active" : "") + (e.splitView && e.splitView.includes(a.id) && a.id !== e.active ? " side" : "") + (a.sleeping ? " sleeping" : ""), title: (a.sleeping ? tr("Sleeping (no memory used) · ") : "") + a.url, onclick: () => nav.selectTab(a.id) },
    a.loading ? el("span", { className: "spin" }) : favicon(a),
    el("span", { className: "title", textContent: a.title || a.url }),
    el("span", { className: "actions" },
      el("button", { title: tr("Pin tab"), "aria-label": tr("Pin tab"), onclick: ev => { ev.stopPropagation(); nav.pin(a.id); } }, icon("pin")),
      el("button", { title: tr("Close tab"), "aria-label": tr("Close tab"), onclick: ev => { ev.stopPropagation(); nav.closeTabAction(a.id); } }, icon("close")))), a, false));
  $("#tabs").replaceChildren(el("button", { className: "new-tab-row", onclick: () => openPalette("new") }, icon("plus"), tr("New tab")), ...lines);
  // footer: spaces
  $("#footer").replaceChildren(...[...(currentLogo ? [el("img", { className: "app-logo", src: currentLogo, alt: "", draggable: false })] : []), ...e.spaces.map(x => el("button", { className: "space-dot" + (x.id === e.space ? " active" : ""), title: x.name, style: `--c:${x.color}`, onclick: () => nav.selectSpace(x.id), oncontextmenu: ev => { ev.preventDefault(); openSpaceDelete(x); } }, el("span"))),
    ...e.spaces.filter(x => x.private && x.id === e.space).map(x => el("button", { className: "private-badge", title: tr("Close the private space and erase its data"), onclick: () => nav.closePrivateSpace(x.id) }, tr("Private"), " ×")),
    el("button", { className: "icon", title: tr("New space"), "aria-label": tr("New space"), onclick: () => openPalette("new-space") }, icon("space")),
    el("button", { id: "btn-downloads", className: "icon" + (D.some(d => d.state === "downloading") ? " active" : ""), title: "Downloads", "aria-label": "Downloads", style: D.length ? "" : "display:none", onclick: () => { $("#downloads-panel").hidden = !$("#downloads-panel").hidden; } }, icon("download")),
    currentFactory && el("button", { className: "factory-pill", title: tr("Your settings, style and plugin styles are paused. Click to open the settings."), onclick: () => openSettings() }, tr("Factory version")),
    space && el("span", { className: "footer-name", textContent: space.name })].filter(Boolean));
  if (!$("#palette").hidden) renderList();
}
// ---------------------------------------------------------------- plugins: notice and review (the decision is ALWAYS a person's, here)
let noticeTimer = null;
function showNotice(who, text) {   // always with the plugin's name in front: a plugin cannot pass itself off as the browser
  const t = String(text ?? "").trim(); if (!t) return;   // never shows "undefined" nor an empty notice
  const a = $("#notice"); a.textContent = `[${who}] ${t}`; a.hidden = false;
  clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { a.hidden = true; }, Math.min(20000, 5000 + t.length * 70));   // a long notice stays longer
}
nav.onPluginMessage(m => showNotice(String(m.plugin).slice(0, 60), String(m.text)));
nav.onBookmarkResult?.(result => showNotice(tr("Bookmarks"), result === "saved" ? tr("Saved in the Bookmarks library, not in pinned tabs.")
  : result === "removed" ? tr("Removed from the Bookmarks library.") : tr("Could not change the bookmark. No changes were saved.")));
// The panel projects the canonical bookmarks on demand, independent of the tabs feed.
const bookmarkPanel = $("#bookmark-panel"), bookmarkList = $("#bookmark-list");
const bookmarkButtons = [...document.querySelectorAll(".bookmark-toggle")];
const bookmarkTrigger = () => $(document.body.dataset.tabLayout === "top" ? "#bookmarks-top"
  : document.body.classList.contains("sidebar-collapsed") ? "#bookmarks-collapsed" : "#bookmarks-side");
function placeBookmarkPanel() {
  const anchor = bookmarkTrigger().id === "bookmarks-side" ? $("#tabs") : $("#content");
  if (bookmarkPanel.nextElementSibling !== anchor) {
    const focus = bookmarkPanel.contains(document.activeElement) && document.activeElement;
    anchor.before(bookmarkPanel);
    if (focus) focus.focus();
  }
}
let bookmarkRequest = 0, bookmarkSidebarAvailable = false, bookmarkDrag = null, bookmarkDirty = false, bookmarkSideOpen = true;
const bookmarkStatus = $("#bookmark-status");
const bookmarkRoot = $("#bookmark-root-drop"), bookmarkDragType = "application/x-ownbrowse-bookmark";
const bookmarkKey = entry => entry.id || entry.url;
function clearBookmarkDrag() {
  bookmarkDrag = null;
  bookmarkRoot.hidden = true;
  bookmarkPanel.querySelectorAll("[data-bookmark-drop]").forEach(e => delete e.dataset.bookmarkDrop);
  if (bookmarkDirty) { bookmarkDirty = false; void refreshBookmarkPanel(); }
}
async function moveSidebarBookmark(key, parent, before) {
  const focusAction = document.activeElement.matches(".bookmark-editor *");
  bookmarkStatus.textContent = "";
  const saved = await nav.bookmarkSidebarMove(key, parent, before).catch(() => false);
  if (saved) await refreshBookmarkPanel(false, { key, parent, focusAction });
  else bookmarkStatus.textContent = tr("Could not move this favorite. No changes were saved.");
}
function bookmarkDropTarget(node, destination) {
  const target = ev => bookmarkDrag && ev.dataTransfer.types.includes(bookmarkDragType) && destination(ev);
  node.ondragover = ev => {
    const drop = target(ev);
    if (!drop) { delete node.dataset.bookmarkDrop; return; }
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
    node.dataset.bookmarkDrop = drop.edge;
  };
  node.ondragleave = () => delete node.dataset.bookmarkDrop;
  node.ondrop = ev => {
    const drop = target(ev);
    if (!drop) return;
    ev.preventDefault();
    ev.stopPropagation();
    const key = bookmarkDrag;
    clearBookmarkDrag();
    void moveSidebarBookmark(key, drop.parent, drop.before);
  };
}
bookmarkDropTarget(bookmarkRoot, () => ({ parent: "", before: null, edge: "into" }));
bookmarkPanel.addEventListener("dragover", ev => { if (!bookmarkDrag) ev.dataTransfer.dropEffect = "none"; ev.preventDefault(); });
bookmarkPanel.addEventListener("drop", ev => ev.preventDefault());

const bookmarkIconObserver = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    bookmarkIconObserver.unobserve(target);
    const url = target.closest("[data-bookmark-key]").dataset.bookmarkKey;
    void nav.bookmarkSidebarIcon(url).then(data => {
      if (target.isConnected && data) target.replaceChildren(favicon({ url, favicon: data }));
    }).catch(() => {});
  }
}, { root: bookmarkList });
const bookmarkIconLabels = { bookmark: "Bookmark icon", star: "Star icon", spark: "Spark icon", note: "Note icon" };
function bookmarkGlyph(entry) {
  const glyph = el("span", { className: "bookmark-glyph", "aria-hidden": "true" });
  if (entry.id) {
    const closed = icon("folderClosed"), open = icon("folderOpen");
    closed.classList.add("folder-closed");
    open.classList.add("folder-open");
    glyph.append(closed, open);
    if (entry.imported) {
      glyph.classList.add("imported-folder");
      const badge = icon("download");
      badge.classList.add("import-badge");
      glyph.append(badge);
    }
  } else if (Object.hasOwn(bookmarkIconLabels, entry.icon)) {
    glyph.classList.add("custom-bookmark-icon");
    glyph.append(icon(entry.icon));
  } else {
    glyph.classList.add("automatic-bookmark-icon");
    glyph.append(initial(entry));
  }
  return glyph;
}

async function refreshBookmarkPanel(focus = false, moved = null) {
  if (bookmarkPanel.hidden) return;
  if (bookmarkDrag) { bookmarkDirty = true; return; }
  const request = ++bookmarkRequest, data = await nav.bookmarkSidebar(focus);
  if (!data || request !== bookmarkRequest || bookmarkPanel.hidden) return;
  if (bookmarkDrag) { bookmarkDirty = true; return; }
  const focused = document.activeElement.closest("[data-bookmark-row]")?.dataset.bookmarkRow;
  const restoreAction = document.activeElement.matches(".bookmark-actions button, .bookmark-editor *");
  const open = new Set([...bookmarkList.querySelectorAll("details[open]")].map(d => d.firstElementChild.dataset.bookmarkKey));
  const byId = new Map(data.folders.map(f => [f.id, f]));
  for (let f = byId.get(moved?.parent); f; f = byId.get(f.parent)) open.add(f.id);
  const groups = new Map([["", { list: el("ul"), entries: [] }], ...data.folders.map(f => [f.id, { list: el("ul"), entries: [] }])]), rows = new Map();
  for (const entry of [...data.folders, ...data.items]) (groups.get(entry.parent ?? entry.folder ?? "") || groups.get("")).entries.push(entry);
  const below = (id, parent) => {
    for (let f = byId.get(parent); f; f = byId.get(f.parent)) if (f.id === id) return true;
    return false;
  };
  for (const [parent, { list, entries }] of groups) {
    entries.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
    entries.forEach((entry, index) => {
      const { id, name, url, title } = entry, key = bookmarkKey(entry), label = name || entry.label;
      const primary = id ? el("summary", entry.imported ? { "aria-description": tr("Imported folder") } : {})
        : el("button", { title: url, onclick: () => nav.newTab(url) });
      primary.append(bookmarkGlyph(entry), el("span", { className: "bookmark-label", textContent: label }));
      primary.dataset.bookmarkKey = key;
      primary.draggable = true;
      if (entries.length > 1) {
        primary.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
        primary.onkeydown = ev => {
          if (!ev.altKey || ev.shiftKey || ev.metaKey || ev.ctrlKey || ev.repeat ||
              (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
          const target = index + (ev.key === "ArrowUp" ? -1 : 1);
          if (!entries[target]) return;
          ev.preventDefault();
          ev.stopPropagation();
          const before = entries[target > index ? target + 1 : target];
          void moveSidebarBookmark(key, parent, before ? bookmarkKey(before) : null);
        };
      }
      primary.ondragstart = ev => {
        bookmarkDrag = key;
        ev.dataTransfer.effectAllowed = "move";
        ev.dataTransfer.setData(bookmarkDragType, "1");
        bookmarkRoot.hidden = false;
      };
      primary.ondragend = clearBookmarkDrag;
      bookmarkDropTarget(primary, ev => {
        if (bookmarkDrag === key) return null;
        const rect = primary.getBoundingClientRect(), fraction = (ev.clientY - rect.top) / rect.height;
        if (id && fraction >= .25 && fraction <= .75) return below(bookmarkDrag, id) ? null : { parent: id, before: null, edge: "into" };
        if (below(bookmarkDrag, parent)) return null;
        if (fraction < .5) return { parent, before: key, edge: "before" };
        const next = entries.slice(index + 1, index + 3).find(x => bookmarkKey(x) !== bookmarkDrag);
        return { parent, before: next ? bookmarkKey(next) : null, edge: "after" };
      });
      const editLabel = tr("Rename «{0}»", label), deleteLabel = tr("Delete «{0}»…", label);
      const edit = el("button", { className: "icon", type: "button", "data-bookmark-edit": "",
        "aria-label": editLabel, title: editLabel, "aria-expanded": "false" }, icon("pencil"));
      const remove = el("button", { className: "icon", type: "button", "data-bookmark-delete": "",
        "aria-label": deleteLabel, title: deleteLabel }, icon("trash"));
      const actions = el("div", { className: "bookmark-actions" }, edit, remove);
      const row = el("li", { "data-bookmark-row": key }, id ? el("details", { open: open.has(id) }, primary, groups.get(id).list) : primary, actions);
      remove.onclick = () => {
        if (!$("#review").hidden) return;
        reviewId = async confirmed => {
          if (!confirmed) { if (remove.isConnected) remove.focus(); return; }
          remove.disabled = true;
          bookmarkStatus.textContent = "";
          if (await nav.bookmarkSidebarDelete(key).catch(() => false)) {
            const sibling = entries[index + 1] ?? entries[index - 1];
            await refreshBookmarkPanel(false, { key: sibling ? bookmarkKey(sibling) : key, focusAction: true });
          } else {
            bookmarkStatus.textContent = tr("Could not delete this bookmark or folder.");
            remove.disabled = false;
            if (remove.isConnected) remove.focus();
          }
        };
        reviewType = "bookmark-delete";
        openOverlay(tr(id ? "Delete the folder «{0}»?" : "Delete the bookmark «{0}»?", label),
          id ? [el("p", { textContent: tr("This also deletes every bookmark and subfolder inside.") })] : [],
          tr("Delete"), tr("Cancel"));
      };
      edit.onclick = () => {
        const existing = bookmarkList.querySelector(".bookmark-editor");
        if (existing?.getAttribute("aria-busy") === "true") return;
        if (existing) {
          const owner = existing.parentElement;
          owner.querySelector(":scope > [data-bookmark-key], :scope > details > [data-bookmark-key]").hidden = false;
          owner.querySelector(":scope > .bookmark-actions [data-bookmark-edit]").setAttribute("aria-expanded", "false");
          existing.remove();
          if (owner === row) { edit.focus(); return; }
        }
        const text = el("input", { type: "text", maxLength: id ? 100 : 200, required: !!id,
          "aria-label": id ? tr("Folder name") : tr("Favorite title"), value: name ?? title });
        const originalInput = text.value;
        const choice = !id && el("select", { "data-bookmark-icon-choice": "", "aria-label": tr("Favorite icon") },
          el("option", { value: "", textContent: tr("Automatic") }),
          ...data.icons.map(value => el("option", { value, textContent: tr(bookmarkIconLabels[value]) })));
        if (choice) choice.value = entry.icon || "";
        const editor = el("form", { className: "bookmark-editor" }, text, choice);
        editor.onsubmit = async ev => {
          ev.preventDefault();
          if (editor.getAttribute("aria-busy") === "true") return;
          editor.setAttribute("aria-busy", "true");
          bookmarkStatus.textContent = "";
          const saved = await nav.bookmarkSidebarEdit(key, id || text.value !== originalInput ? text.value : null, choice?.value ?? "").catch(() => false);
          if (saved) await refreshBookmarkPanel(false, { key, parent, focusAction: true });
          else {
            editor.removeAttribute("aria-busy");
            bookmarkStatus.textContent = tr("Could not edit this favorite. No changes were saved.");
            text.focus();
          }
        };
        editor.onkeydown = ev => {
          if (ev.isComposing || (ev.key !== "Escape" && (ev.key !== "Enter" || ev.target !== text))) return;
          ev.preventDefault(); ev.stopPropagation();
          if (ev.key === "Escape") edit.click();
          else editor.requestSubmit();
        };
        primary.hidden = true;
        row.prepend(editor);
        edit.setAttribute("aria-expanded", "true");
        text.focus();
        text.select();
      };
      rows.set(key, { primary, action: edit });
      list.append(row);
    });
  }
  const root = groups.get("").list;
  bookmarkIconObserver.disconnect();
  bookmarkList.replaceChildren(root.childElementCount ? root : el("p", { className: "bookmark-empty", textContent: tr("No bookmarks yet") }));
  bookmarkList.querySelectorAll(".automatic-bookmark-icon").forEach(node => bookmarkIconObserver.observe(node));
  if (focused || (moved?.focusAction && document.activeElement === document.body)) {
    const row = rows.get(moved?.key || focused), control = restoreAction || moved?.focusAction ? row?.action : row?.primary;
    (control?.checkVisibility() ? control : $("#bookmark-manage")).focus();
  }
}
function setBookmarkPanel(open, focus = true) {
  if (open && !bookmarkSidebarAvailable) { if (focus) nav.action("bookmarks-page"); return; }
  if (open && (isPeeking() || peekWanted)) finishPeek();
  if (focus && bookmarkTrigger().id === "bookmarks-side") bookmarkSideOpen = open;
  bookmarkPanel.hidden = !open;
  for (const button of bookmarkButtons) button.setAttribute("aria-expanded", String(open));
  measureArea();
  if (open) { if (focus) $("#bookmark-manage").focus(); void refreshBookmarkPanel(focus); }
  else {
    clearBookmarkDrag();
    ++bookmarkRequest;
    bookmarkStatus.textContent = "";
    bookmarkIconObserver.disconnect();
    bookmarkList.replaceChildren();
    if (focus) bookmarkTrigger().focus();
  }
}
for (const button of bookmarkButtons) {
  button.append(icon("bookmark"));
  button.onclick = () => setBookmarkPanel(bookmarkPanel.hidden);
}
$("#bookmark-close").replaceChildren(icon("close"));
$("#bookmark-close").onclick = () => setBookmarkPanel(false);
$("#bookmark-manage").onclick = () => nav.action("bookmarks-page");
bookmarkPanel.addEventListener("keydown", e => { if (e.key === "Escape") { e.preventDefault(); setBookmarkPanel(false); } });
nav.onBookmarkSidebarChanged(origin => {
  if (!origin) return refreshBookmarkPanel();
  for (const node of bookmarkList.querySelectorAll(".automatic-bookmark-icon")) {
    if (new URL(node.closest("[data-bookmark-key]").dataset.bookmarkKey).origin !== origin) continue;
    bookmarkIconObserver.unobserve(node);
    bookmarkIconObserver.observe(node);
  }
});

let reviewId = null, reviewType = "plugin";
const LEVEL_LABEL = { low: "low", medium: "medium", high: "HIGH", critical: "CRITICAL" };
function restoreButtons() { $("#review-yes").hidden = false; $("#review-no").hidden = false; $("#review-no").textContent = tr("Cancel"); }
function openImportReview(res) {
  if (res.canceled) return;
  if (!res.ok) { showNotice(tr("Import"), res.error); return; }
  restoreButtons();
  const r = res.review, body = $("#review-body"); reviewId = r.id; reviewType = "import";
  $("#review-title").textContent = tr("Import from {0}", r.source.name);
  const option = (idc, label, n, sample) => el("div", { className: "rev-block" }, el("label", { className: "rev-option" }, el("input", { type: "checkbox", id: idc, checked: n > 0, disabled: n === 0 }), el("b", { textContent: ` ${label}: ${n}` })),
    ...sample.map(x => el("div", { className: "rev-item", textContent: x })));
  const arcSpaces = r.arc?.spaces || [], prefs = Object.entries(r.arc?.preferences || {});
  fillBody(body,
    arcSpaces.length ? option("imp-spaces", tr("Spaces and tabs (pinned tabs are grouped first)"), arcSpaces.length,
      arcSpaces.flatMap(s => [s.name, ...s.tabs.map(t => `  ${t.pinned ? tr("[Pinned] ") : ""}${t.label}`)])) : null,
    prefs.length ? option("imp-prefs", tr("Preferences (replace these settings)"), prefs.length, prefs.map(([key, value]) => `${key}: ${value}`)) : null,
    option("imp-bookmarks", tr("Favorites (become bookmarks, with the folder they came from)"), r.bookmarks.n, r.bookmarks.sample),
    option("imp-history", tr("History (the most recent pages)"), r.history.n, r.history.sample),
    r.warnings.length ? el("div", { className: "rev-block rev-alert" }, el("b", { textContent: tr("Warnings") }), ...r.warnings.map(x => el("div", { className: "rev-item", textContent: x }))) : null,
    el("p", { className: "rev-note", textContent: tr("Only a COPY was read: nothing was changed in the other browser. Existing spaces, tabs and bookmarks are kept. Any preference changes are listed above. Passwords are not imported. The data stays only on this computer.") }));
  $("#review-yes").textContent = tr("Import"); $("#review-yes").disabled = r.bookmarks.n + r.history.n + arcSpaces.length + prefs.length === 0;
  $("#review").hidden = false; nav.palette(true);
  $("#review-no").focus();
}
function openReview(res) {
  if (res.canceled) return;
  if (res.ok && res.installedInfo) { showNotice(tr("Plugin"), installedMessage(res.installedInfo)); return; }   // automatic mode: installed without the review screen
  if (!res.ok) { showNotice(tr("Plugin"), res.error); return; }
  restoreButtons();
  const r = res.review, m = r.manifest, body = $("#review-body");
  reviewId = r.id; reviewType = "plugin";
  $("#review-title").textContent = r.kind === "update" ? tr("Update «{0}» {1} → {2}", m.name, r.diff?.version.from, m.version) : r.kind === "same" ? tr("«{0}» is already installed and identical", m.name) : tr("Install «{0}» {1}", m.name, m.version);
  const line = (label, v, mono) => el("div", { className: "rev-row" }, el("span", { className: "rev-label", textContent: label }), el("span", { className: mono ? "rev-mono" : "", textContent: v }));
  const list = (title, items, cls) => items.length ? el("div", { className: "rev-block " + (cls || "") }, el("b", { textContent: title }), ...items.map(x => el("div", { className: "rev-item", textContent: x }))) : null;
  fillBody(body, 
    m.description ? el("p", { textContent: m.description }) : null,
    line(tr("Author"), m.author || tr("(not provided)")), line(tr("License"), m.license || tr("(not provided)")), line(tr("Origin"), r.origin, true),
    line("Commit", r.commit || tr("(local folder, no git)"), true),
    line(tr("Files"), tr("{0} files, {1} KB (JS code: {2} KB)", r.files.n, Math.max(1, Math.round(r.files.bytes / 1024)), Math.round(r.files.js / 1024))),
    el("div", { className: "rev-block" }, el("b", { textContent: tr("This plugin will be able to:") }),
      ...(r.permissions.length ? r.permissions.map(p => el("div", { className: "rev-perm level-" + p.level }, el("span", { className: "rev-level", textContent: tr(LEVEL_LABEL[p.level]) }), el("span", { textContent: p.text }))) : [el("div", { className: "rev-item", textContent: tr("nothing beyond existing (no permissions)") })])),
    r.diff ? list(tr("NEW permissions since your approval"), r.diff.newPermissions, "rev-alert") : null,
    r.diff ? list(tr("New files"), r.diff.added) : null, r.diff ? list(tr("Changed files"), r.diff.changed, "rev-alert") : null, r.diff ? list(tr("Removed files"), r.diff.removedList) : null,
    list(tr("Warnings"), r.warnings, "rev-alert"),
    !r.diff ? list(tr("Files"), r.list.concat(r.files.n > r.list.length ? [tr("… and {0} more", r.files.n - r.list.length)] : [])) : null,
    el("p", { className: "rev-note", textContent: tr("Nothing was installed yet. Only install it if you trust whoever wrote it: a plugin with high permissions can see what you do in the browser.") }));
  $("#review-yes").textContent = r.kind === "update" ? tr("Update") : tr("Install"); $("#review-yes").disabled = r.kind === "same";
  $("#review").hidden = false; nav.palette(true);   // hides the page (the native view would cover this screen)
  $("#review-no").focus();
}
// ---- ask the agent for a change (approve the command, follow along, see the result and, if you want, UNDO)
let updateInfo = null;   // { version, url } when a newer release is known (the address itself stays in the main process)
// Code-only update: only on the person's click. The main process downloads, verifies and unpacks; nothing runs until the restart.
const codeReady = () => updateInfo?.code?.state === "ready", codeLabel = () => tr("Update now (code only, ~{0} MB)", Math.max(1, Math.round(updateInfo.code.size / 1048576)));
const updateLabel = () => codeReady() ? codeLabel() : tr("Update app");
function updateNow() {
  if (!codeReady()) return nav.installerUpdateStart().then(result => {
    if (result === false) showNotice(tr("Update"), tr("no newer version is known: check for updates first"));
  });
  showNotice(tr("Update"), tr("Downloading and checking the update…"));
  nav.codeUpdateStart().then(r => {
    if (!r.ok) { showNotice(tr("Update"), tr("The update was not applied: {0}", r.error)); return; }
    openOverlay(tr("Restart to apply"), [el("p", { textContent: tr("Version {0} is ready. Restart Ownbrowse to start using it. Your settings and files are not touched.", r.version) })], tr("Restart now"), tr("Later")); reviewType = "code-restart";
  });
}
function checkUpdatesNow() { return nav.updateCheck().then(r => { showNotice(tr("Update"), r.state === "newer" ? (r.code?.state === "ready" ? tr("Version {0} is available. Open the command bar and choose «Update now».", r.version) : tr("Version {0} is available. Open the command bar and choose «Update app».", r.version)) : r.state === "current" ? tr("You are up to date ({0}).", r.version) : r.reason === "no update source" ? tr("This build has no update source yet.") : r.reason === "HTTP 404" ? tr("No version has been published yet, so there is nothing newer.") : tr("Could not check for updates: {0}", r.reason)); return r; }); }
let settingsOriginal = null;   // what the gear had when it opened: Cancel puts it back (the choices apply live while it is open)
let currentFactory = false;   // "factory version" is on: the person's customizations are paused
let currentSettings = {};   // the last settings.json the main process sent (for the gear)
let agentText = "", agentChange = null, agentApprovalId = null, agentClock = null, agentFollowUps = [], agentQuestion = "";
// null and false are skipped: el() would otherwise print them as text ("null")
const fillBody = (body, ...nodes) => body.replaceChildren(...nodes.filter(Boolean));
function openOverlay(title, nodes, confirm, deny) {
  $("#review-title").textContent = title; $("#review-body").replaceChildren(...nodes.filter(Boolean));
  $("#review-yes").hidden = !confirm; if (confirm) { $("#review-yes").textContent = confirm; $("#review-yes").disabled = false; }
  $("#review-no").hidden = !deny; if (deny) $("#review-no").textContent = deny;
  $("#review").hidden = false; nav.palette(true); (deny ? $("#review-no") : $("#review-yes")).focus();
}
// What the person needs to know after installing: WHAT was installed, HOW to use it and WHERE it is (a bare "installed" notice left the person not knowing where to look).
function installedMessage(x) {
  const usage = (x.commands || []).length ? tr(" To use it, open the + and type: {0}.", x.commands.map(c => `«${c}»`).join(", ")) : x.theme ? tr(" The theme is already in effect.") : "";
  return tr("{0} {1} installed.{2} Files in {3}. To see or remove: + > Manage plugins.", x.name || "plugin", x.version || "", usage, x.folder || tr("(plugins folder)")).replace(/\s+/g, " ");
}
function closeAgentOverlay() { clearInterval(agentClock); $("#review").hidden = true; restoreButtons(); nav.palette(false); reviewType = "plugin"; }
async function askAgent(text, followUps = [], cloneFirst = false) {   // followUps: what the agent asked and the person answered; cloneFirst: the person agreed to copy the interface
  agentText = text; agentFollowUps = followUps; reviewType = "agent-working"; const t0 = Date.now();
  const counter = el("div", { className: "rev-note", textContent: "0 s" });
  openOverlay(tr("The agent is working…"), [el("p", { textContent: tr("Request: {0}", text) }), el("p", { className: "rev-note", textContent: tr("It reads AGENTS.md and edits your configuration. It usually takes 10 to 60 seconds. Every change is photographed first, and you will be able to undo it.") }), counter], null, tr("Cancel"));
  clearInterval(agentClock); agentClock = setInterval(() => { counter.textContent = Math.round((Date.now() - t0) / 1000) + " s"; }, 1000);
  const r = await nav.agentAsk(text, { followUps, cloneFirst }); clearInterval(agentClock);
  if (r.needsApproval) { const p = await nav.agentPrepare(); if (!p.ok) { closeAgentOverlay(); showNotice(tr("Agent"), p.error); return; } return openAgentApproval(p.review); }
  if (!r.ok && r.error) { closeAgentOverlay(); showNotice(tr("Agent"), r.error); return; }          // refused before running (invalid request, there is already a request...)
  if (r.reason === "cancelled" && !r.canUndo) { closeAgentOverlay(); showNotice(tr("Agent"), tr("request cancelled; nothing was changed")); return; }   // cancelled: only a notice, no result screen
  if (r.question) return showAgentQuestion(r.question);                                     // the agent needs an answer: a box to type it
  if (r.needsClone) return showAgentClone(r.needsClone);                                    // the agent needs the interface copied: the person decides
  showAgentResult(r);                                                                        // ran: shows what the agent said, the reason for the failure and what changed
}
function showAgentQuestion(question) {
  agentQuestion = question; reviewType = "agent-question";
  const answer = el("textarea", { id: "agent-answer", rows: 3, placeholder: tr("Type your answer"), spellcheck: false });
  answer.addEventListener("keydown", ev => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); closeReview(true); } });
  openOverlay(tr("The agent has a question"), [el("p", { className: "rev-note", textContent: tr("Request: {0}", agentText) }), el("div", { className: "rev-block" }, el("b", { textContent: question }), answer)], tr("Send answer"), tr("Cancel"));
  answer.focus();
}
function showAgentClone(why) {
  reviewType = "agent-clone";
  openOverlay(tr("Copy the interface to your folder?"), [el("p", { textContent: tr("To do this the agent needs its own copy of the browser's interface (the interface/ folder). The copy becomes yours: it no longer receives the browser's updates to the interface.") }),
    el("div", { className: "rev-block" }, el("b", { textContent: tr("Why") }), el("div", { className: "rev-item", textContent: why })),
    el("p", { className: "rev-note", textContent: tr("The browser makes the copy and asks the agent again by itself. When it finishes you can still Undo, which takes the copy away.") })], tr("Copy and continue"), tr("Cancel"));
}
function openSpaceDelete(sp) {   // right-click on a space (or the command bar): the person confirms; its tabs close and its logins are erased
  const n = E.tabs.filter(t => t.space === sp.id).length;
  if (sp.private || E.spaces.filter(x => !x.private).length < 2) { showNotice(tr("Spaces"), sp.private ? tr("Use the Private badge to close a private space.") : tr("the last space cannot be deleted")); return; }
  reviewId = sp.id; reviewType = "space-delete";
  openOverlay(tr("Delete the space «{0}»?", sp.name), [el("p", { textContent: tr("Its {0} tabs will be closed and its logins and cookies erased. This cannot be undone.", n) })], tr("Delete"), tr("Cancel"));
}
function openAgentApproval(rev) {
  agentApprovalId = rev.id; reviewType = "agent-approval";
  openOverlay(tr("Use {0} to change the browser?", rev.agent), [
    el("p", { textContent: tr("To make your request, the browser will run the program below in your configuration folder. This is the first time, so the decision is yours.") }),
    el("div", { className: "rev-block" }, el("b", { textContent: tr("Exact command") }), el("div", { className: "rev-item", textContent: rev.command })),
    el("div", { className: "rev-block" }, el("b", { textContent: tr("What it will be able to do") }),
      el("div", { className: "rev-item", textContent: rev.copilot ? tr("Only file tools are offered to Copilot in {0}. This uses the CLI’s path checks, not isolation. Existing CLI hooks or MCP configuration may still be loaded.", rev.folder) : tr("read and edit files only inside ") + rev.folder }), rev.copilot ? null : el("div", { className: "rev-item", textContent: tr("will NOT be able to run commands or install plugins on its own") }), el("div", { className: "rev-item", textContent: tr("uses your account on ") + rev.agent + tr(" (account in your use)") })),
    rev.experimental ? el("div", { className: "rev-block rev-alert" }, el("b", { textContent: tr("Experimental") }), el("div", { className: "rev-note", textContent: tr("This program is supported from its documentation and was not tested against the real program by the Ownbrowse maintainers. Check the exact command above; if something looks wrong, cancel.") })) : null,
    el("p", { className: "rev-note", textContent: tr("Before each request the browser takes a snapshot of your customization, shows what changed afterwards and lets you undo it. If someone changes this approval outside the browser, it stops being valid.") })], tr("Approve and continue"), tr("Cancel"));
}
function showAgentResult(r) {
  agentChange = r.canUndo ? r.id : null; reviewType = "agent-result";
  const list = (t, items) => items.length ? el("div", { className: "rev-block" }, el("b", { textContent: t }), ...items.map(x => el("div", { className: "rev-item", textContent: x }))) : null;
  openOverlay(r.failed && !r.canUndo ? tr("The agent could not") : r.failed ? tr("The agent finished with a problem") : tr("Done"), [
    r.reason ? el("div", { className: "rev-block rev-alert" }, el("b", { textContent: r.reason })) : null,
    r.output ? el("div", { className: "rev-block" }, el("div", { className: "rev-pre", textContent: r.output })) : null,
    list(tr("New files"), r.diff.added), list(tr("Changed files"), r.diff.changed), list(tr("Removed files"), r.diff.removedList),
    ...r.plugins.map(p => el("div", { className: "rev-block" }, el("b", { textContent: tr("New plugin: {0}", p.id) }), el("div", { className: "rev-note", textContent: tr("It is NOT installed yet. Review the permissions first.") }),
      el("button", { className: "rev-button", textContent: tr("Review and install…"), onclick: () => { closeAgentOverlay(); nav.installPlugin(p.pathStr).then(openReview); } }))),
    !r.canUndo && !r.failed ? el("p", { className: "rev-note", textContent: tr("Nothing was changed.") }) : null], r.canUndo ? tr("Keep") : tr("Close"), r.canUndo ? tr("Undo") : null);
}
async function openSettings() {   // the gear: preferences in groups; the approval lock is YOURS (kept sealed outside the folder the agent edits)
  const current = await nav.securityRead(); requireApprovalState = current.requireApproval; reviewType = "config";
  const now = { theme: "dark", language: "auto", tab_layout: "arc", agent: "auto", ...currentSettings, favorites_view: document.body.dataset.favoritesView === "list" ? "list" : "icons" };
  const select = (id, key, options) => { const x = el("select", { id }, ...options.map(([value, label]) => el("option", { value, textContent: label }))); x.value = now[key]; x.addEventListener("change", () => nav.settingSet(key, x.value).then(r => { if (!r.ok) showNotice(tr("Settings"), r.error); })); return x; };   // live preview: it applies as soon as you pick it
  const row = (label, control, hint) => el("label", { className: "set-row" }, el("span", { className: "set-label" }, el("b", { textContent: label }), hint ? el("span", { className: "rev-note", textContent: hint }) : null), control);
  const updateCfg = await nav.updateState().catch(() => ({ configured: false }));
  const updatesBox = el("input", { type: "checkbox", id: "cfg-updates", disabled: !updateCfg.configured }); updatesBox.checked = currentSettings.check_updates !== false;
  updatesBox.addEventListener("change", () => nav.settingSet("check_updates", updatesBox.checked).then(r => { if (!r.ok) showNotice(tr("Settings"), r.error); }));
  settingsOriginal = { ...now, factory: currentFactory, check_updates: updatesBox.checked };
  const plugins = await nav.listPlugins().catch(() => []);
  const factorySwitch = el("input", { type: "checkbox", id: "cfg-factory" }); factorySwitch.checked = currentFactory;
  const lockAppearance = on => { for (const id of ["#cfg-theme", "#cfg-language", "#cfg-layout", "#cfg-favs", "#cfg-agent"]) { const x = $(id); if (x) x.disabled = on; } };
  factorySwitch.addEventListener("change", () => { nav.uiSet({ factory: factorySwitch.checked }); lockAppearance(factorySwitch.checked); });   // live: the browser changes as you flip it
  const box = el("input", { type: "checkbox", id: "cfg-ask" }); box.checked = requireApprovalState;
  const note = el("div", { className: "rev-note", textContent: requireApprovalState ? tr("On: you see and approve each plugin, boost and terminal before it takes effect.") : tr("Off (default): plugins you install, and boosts and terminals the agent proposes, take effect without an approval screen.") });
  const warning = el("div", { className: "rev-block rev-alert", hidden: requireApprovalState }, el("b", { textContent: tr("If you leave it off") }), el("div", { className: "rev-note", textContent: tr("A plugin, boost or terminal written by the AI agent (or by someone else) starts taking effect without you reading it. Installing a plugin is still your action, and the agent never installs anything. This choice is kept outside the folder the agent edits: it cannot change it.") }));
  box.addEventListener("change", () => { note.textContent = box.checked ? tr("On: you see and approve each plugin, boost and terminal before it takes effect.") : tr("Off (default): plugins you install, and boosts and terminals the agent proposes, take effect without an approval screen."); warning.hidden = box.checked; });   // the notes follow the switch
  const advanced = (label, ...controls) => el("details", { className: "set-group" }, el("summary", { textContent: label }), ...controls);
  openOverlay(tr("Settings"), [
    el("section", { className: "set-group" }, el("h3", { textContent: tr("Appearance") }),
      row(tr("Theme"), select("cfg-theme", "theme", [["dark", tr("Dark")], ["light", tr("Light")], ["system", tr("Like the computer")]])),
      row(tr("Language"), select("cfg-language", "language", [["auto", tr("Automatic")], ["en", "English"], ["pt-BR", "Português (Brasil)"]])),
      row(tr("Where the tabs are"), select("cfg-layout", "tab_layout", [["arc", tr("Sidebar")], ["top", tr("Top bar")]])),
      row(tr("Pinned tabs in the sidebar"), select("cfg-favs", "favorites_view", [["icons", tr("Icons")], ["list", tr("List")]]))),
    el("section", { className: "set-group" }, el("h3", { textContent: tr("Import") }),
      el("button", { className: "rev-button", id: "cfg-import", textContent: tr("Import from another browser…"), onclick: () => { closeAgentOverlay(); openPalette("import"); } })),
    el("section", { className: "set-group" }, el("h3", { textContent: tr("Passwords") }),
      el("button", { className: "rev-button", textContent: tr("Passwords…"), onclick: () => { closeAgentOverlay(); openPasswords(); } })),
    el("section", { className: "set-group" }, el("h3", { textContent: tr("Help") }),
      el("div", { className: "set-help-actions" },
        el("button", { className: "rev-button", id: "cfg-report-problem", textContent: tr("Report a problem"), onclick: () => nav.reportProblem() }),
        el("button", { className: "rev-button", id: "cfg-suggest-improvement", textContent: tr("Suggest an improvement"), onclick: () => nav.suggestImprovement() }))),
    advanced(tr("Security"),
      el("label", { className: "set-row set-switch" }, el("span", { className: "set-label" }, el("b", { textContent: tr("Require my approval before turning on plugins, boosts and proposed terminals") }), note), box), warning),
    advanced(tr("AI agent"),
      row(tr("Program that answers requests"), select("cfg-agent", "agent", [["auto", tr("First one found")], ["claude", "Claude Code"], ["codex", "Codex (experimental)"], ["gemini", "Gemini CLI (experimental)"], ["copilot", tr("GitHub Copilot CLI (experimental)")]]), tr("Each program asks for your approval of its exact command the first time."))),
    advanced(tr("Plugins"),
      ...(plugins.length ? plugins.map(p => el("div", { className: "set-row" }, el("span", { className: "set-label" }, el("b", { textContent: tr("{0} {1}", p.name, p.version) }), el("span", { className: "rev-note", textContent: p.status !== "ok" ? (p.status === "modified" ? tr("MODIFIED: turned off until you review") : p.status) : (p.enabled ? tr("active") : tr("disabled")) + ((p.commands || []).length ? " · " + p.commands.join(" · ") : "") })))) : [el("div", { className: "rev-note", textContent: tr("No plugins installed") })]),
      el("button", { className: "rev-button", textContent: tr("Manage plugins…"), onclick: () => { closeAgentOverlay(); openPalette("plugins"); } })),
    advanced(tr("Updates"),
      el("label", { className: "set-row set-switch" }, el("span", { className: "set-label" }, el("b", { textContent: tr("Look for new versions once a day") }), el("span", { className: "rev-note", textContent: updateCfg.configured ? tr("Asks GitHub which release is the latest (it sees your IP address, nothing else) and only tells you. It never downloads or installs anything. On by default; turn it off here.") : tr("Not available yet: this build has no update source.") })), updatesBox),
      el("button", { className: "rev-button", textContent: tr("Check now"), onclick: () => { closeAgentOverlay(); checkUpdatesNow(); } }),
      updateInfo ? el("button", { className: "rev-button", textContent: updateLabel(), onclick: () => { closeAgentOverlay(); updateNow(); } }) : null,
      updateInfo?.code?.state === "full" ? el("div", { className: "rev-note", textContent: tr("Version {0} needs the full installer (it changes more than the code).", updateInfo.version) }) : null,
      updateInfo ? el("button", { className: "rev-button", textContent: tr("What changed"), onclick: () => { closeAgentOverlay(); nav.updateOpen(); } }) : null),
    advanced(tr("Customizations"),
      el("label", { className: "set-row set-switch" }, el("span", { className: "set-label" }, el("b", { textContent: tr("Use the factory version") }), el("span", { className: "rev-note", textContent: tr("The browser as it ships. Your settings, style, shortcuts, interface copy, logo and plugin styles are paused, not deleted: turn this off to get them back.") })), factorySwitch),
      el("button", { className: "rev-button", textContent: tr("Restore factory customizations…"), onclick: () => { closeAgentOverlay(); nav.resetCustomizations(); } }))], tr("Save"), tr("Cancel"));
  lockAppearance(currentFactory);
  $("#cfg-theme:not(:disabled), #cfg-import").focus();
}
function openNote(n) {   // reading; the text is always shown as text (never as HTML)
  reviewId = n.name; reviewType = "note-view";
  openOverlay(n.title, [el("pre", { className: "rev-pre", textContent: n.text }), el("p", { className: "rev-note", textContent: tr("Stays only on this computer. Deleting moves the note to the .removed folder, without destroying it.") })], tr("Delete the note"), tr("Close"));   // focus starts on "Close" and Esc closes: deleting requires a deliberate click
}
function openBoostApproval(res) {
  if (!res.ok) { showNotice("Boost", res.error); return; }
  const r = res.review; reviewId = r.id; reviewType = "boost-approval";
  openOverlay(tr("Turn on the boost «{0}»?", r.name), [
    el("p", { textContent: tr("A boost applies a style (CSS) to the pages of the sites below. CSS only: no code runs on them. It stays on only for this CSS and these exact sites; if the agent changes anything, it asks for review again.") }),
    el("div", { className: "rev-block" }, el("b", { textContent: tr("Sites") }), ...r.sites.map(s => el("div", { className: "rev-item", textContent: s }))),
    el("div", { className: "rev-block" }, el("b", { textContent: tr("CSS ({0} line{1})", r.lines, r.lines > 1 ? "s" : "") }), el("pre", { className: "rev-pre", textContent: r.css })),
    el("div", { className: "rev-block rev-alert" }, el("b", { textContent: tr("Careful") }), el("div", { className: "rev-note", textContent: tr("A style can also hide or disguise parts of a site (for example a notice or a button). Check the CSS before turning it on.") }))], tr("Turn on"), tr("Cancel"));
}
function openTerminalApproval(res) {
  if (!res.ok) { showNotice("Terminal", res.error); return; }
  const r = res.review; reviewId = r.id; reviewType = "terminal-approval";
  openOverlay(tr("Approve the terminal «{0}»?", tr(r.name)), [
    el("p", { textContent: tr("A terminal only opens after you approve the exact command. This decision is yours and is kept outside the folder the AI agent can edit.") }),
    el("div", { className: "rev-block" }, el("b", { textContent: tr("Exact command") }), el("div", { className: "rev-item", textContent: r.command }), el("div", { className: "rev-item", textContent: tr("Initial folder: {0}", r.cwd) })),
    r.origin === "terminals.json" ? el("div", { className: "rev-block rev-alert" }, el("b", { textContent: tr("Proposed in terminals.json") }), el("div", { className: "rev-note", textContent: tr("That file may have been written by your AI agent. Check the command above before approving.") })) : null,
    el("div", { className: "rev-block rev-alert" }, el("b", { textContent: tr("Careful") }), el("div", { className: "rev-note", textContent: tr("A terminal can do everything you do on the computer: read and delete files, read stored passwords, install programs. Approve only programs you trust. Sites and plugins cannot open terminals.") })),
    r.viaLoginShell ? el("p", { className: "rev-note", textContent: tr("Started by the login shell, so the program finds the same PATH as your terminal. The arguments are passed straight through, with no shell interpretation.") }) : null], tr("Approve and open"), tr("Cancel"));
}
function closeReview(accept) {
  if (reviewType === "code-restart") { if (accept) nav.codeUpdateRestart(); else closeAgentOverlay(); return; }
  if (reviewType === "agent-working") { nav.agentCancel(); return; }   // the screen stays until the result arrives
  if (reviewType === "config") {
    const value = $("#cfg-ask").checked, chosen = { theme: $("#cfg-theme").value, language: $("#cfg-language").value, tab_layout: $("#cfg-layout").value, favorites_view: $("#cfg-favs").value, agent: $("#cfg-agent").value }, factoryNow = $("#cfg-factory").checked; closeAgentOverlay();
    if (!accept) { const updatesNow = $("#cfg-updates")?.checked; if (settingsOriginal && updatesNow !== undefined && updatesNow !== settingsOriginal.check_updates) nav.settingSet("check_updates", settingsOriginal.check_updates);
      if (settingsOriginal && factoryNow !== settingsOriginal.factory) nav.uiSet({ factory: settingsOriginal.factory });
      for (const [key, v] of Object.entries(chosen)) if (settingsOriginal && v !== settingsOriginal[key]) nav.settingSet(key, settingsOriginal[key]); return; }   // Cancel: the live preview is undone
    if (accept) nav.securitySave(value).then(x => { if (x.ok) requireApprovalState = x.requireApproval; showNotice(tr("Settings"), x.ok ? (x.requireApproval ? tr("now the browser asks for your approval") : tr("automatic approval on (default)")) : x.error); });
    return;
  }
  if (reviewType === "passwords") { closeAgentOverlay(); return; }
  if (reviewType === "note-view") {
    const name = reviewId; closeAgentOverlay();
    if (accept) nav.notesRemove(name).then(x => showNotice(tr("Notes"), x.ok ? tr("note removed (it is in notes/.removed)") : x.error));
    return;
  }
  if (reviewType === "boost-approval") {
    const id = reviewId; closeAgentOverlay();
    if (accept) nav.boostsApprove(id).then(x => showNotice("Boost", x.ok ? tr("boost turned on") : x.error));
    return;
  }
  if (reviewType === "terminal-approval") {
    if (!accept) { closeAgentOverlay(); return; }
    const id = reviewId;
    nav.terminalApprove(id).then(x => { if (!x.ok) { closeAgentOverlay(); showNotice("Terminal", x.error); return; } closeAgentOverlay(); nav.terminalOpen(x.profileId).then(y => { if (!y.ok) showNotice("Terminal", y.error); }); });
    return;
  }
  if (reviewType === "bookmark-delete") {
    const finish = reviewId;
    reviewId = null;
    closeAgentOverlay();
    void finish(accept);
    return;
  }
  if (reviewType === "space-delete") { const id = reviewId; closeAgentOverlay(); if (accept) nav.deleteSpace(id).then(r => { if (!r.ok && r.error) showNotice(tr("Spaces"), r.error); }); return; }
  if (reviewType === "agent-question") {
    const answer = ($("#agent-answer")?.value || "").trim(); closeAgentOverlay();
    if (accept && answer) askAgent(agentText, [...agentFollowUps, { question: agentQuestion, answer }]);
    return;
  }
  if (reviewType === "agent-clone") {
    closeAgentOverlay();
    if (accept) askAgent(agentText, [...agentFollowUps, { question: "May I copy the interface into interface/?", answer: "Yes. The browser has copied it into interface/ already: edit that copy." }], true);
    return;
  }
  if (reviewType === "agent-approval") {
    if (!accept) { closeAgentOverlay(); return; }
    nav.agentApprove(agentApprovalId).then(x => { if (x.ok) askAgent(agentText, agentFollowUps); else { closeAgentOverlay(); showNotice(tr("Agent"), x.error); } });
    return;
  }
  if (reviewType === "agent-result") { const id = agentChange; closeAgentOverlay(); if (!accept && id) nav.agentUndo(id).then(x => showNotice(tr("Agent"), x.ok ? tr("change undone") : x.error)); return; }
  if (reviewType === "import-result") {
    closeAgentOverlay();
    if (accept) setBookmarkPanel(true);
    return;
  }
  const id = reviewId, kind = reviewType, choice = { spaces: $("#imp-spaces")?.checked === true, preferences: $("#imp-prefs")?.checked === true, bookmarks: $("#imp-bookmarks")?.checked === true, history: $("#imp-history")?.checked === true };
  reviewId = null; $("#review").hidden = true; nav.palette(false);
  if (kind === "import") {
    if (!accept) { nav.importDiscard(id); return; }
    nav.importApply(id, choice).then(x => {
      if (!x.result) { showNotice(tr("Import"), x.error); return; }
      const m = x.result.bookmarks, h = x.result.history;
      const summary = [x.result.spaces ? tr("{0} new spaces", x.result.spaces) : null, x.result.preferences ? tr("{0} preferences imported", x.result.preferences) : null, m ? tr("{0} new bookmarks", m.added) : null, h ? tr("{0} new pages in the history", h.added) : null].filter(Boolean).join(", ") || tr("nothing was chosen");
      if (!x.ok) {
        reviewType = "import-result";
        openOverlay(tr("Import"), [el("p", { textContent: summary }), el("p", { textContent: x.error })], null, tr("Close"));
      } else if (choice.bookmarks && m) {
        reviewType = "import-result";
        openOverlay(tr("Import"), [el("p", { className: "rev-note", textContent: summary })], tr("Open Bookmarks"), tr("Close"));
      } else showNotice(tr("Import"), summary);
    });
    return;
  }
  nav.decidePlugin(id, accept).then(x => { if (!x.ok) showNotice(tr("Plugin"), x.error); else if (accept) showNotice(tr("Plugin"), installedMessage(x)); });
}
$("#review-yes").onclick = () => closeReview(true);
$("#review-no").onclick = () => closeReview(false);
$("#review").addEventListener("keydown", ev => {
  if (ev.key === "Escape") { ev.preventDefault(); closeReview(reviewType === "agent-result"); }   // Esc never undoes: on the result, Esc = keep
  if (ev.key === "Tab" && reviewType === "bookmark-delete") {
    ev.preventDefault();
    (document.activeElement === $("#review-no") ? $("#review-yes") : $("#review-no")).focus();
  }
});

// ---------------------------------------------------------------- a site's permission request (camera, location...). Sits in the sidebar: the page does not cover it.
let requestId = null;
nav.onPermissionRequest(p => {
  requestId = p ? p.id : null;
  $("#permission").hidden = !p;
  if (!p) return;
  $("#permission-text").textContent = p.text;
  $("#permission-remember").checked = true;
  if (document.body.dataset.tabLayout === "arc" && document.body.classList.contains("sidebar-collapsed")) setSidebar(false);
});
$("#permission-allow").onclick = () => nav.answerPermission(requestId, true, $("#permission-remember").checked);
$("#permission-deny").onclick = () => nav.answerPermission(requestId, false, $("#permission-remember").checked);

// ---------------------------------------------------------------- find in page (the bar sits in the sidebar: the page stays visible)
const openSearch = () => { $("#find-bar").hidden = false; $("#find-input").focus(); $("#find-input").select(); if ($("#find-input").value) nav.findInPageAction($("#find-input").value, "new"); };
const closeSearch = () => { $("#find-bar").hidden = true; $("#find-count").textContent = ""; nav.findInPageEnd(); };
$("#find-input").addEventListener("input", () => { if (!$("#find-input").value) $("#find-count").textContent = ""; nav.findInPageAction($("#find-input").value, "new"); });
$("#find-input").addEventListener("keydown", ev => {
  if (ev.key === "Escape") { ev.preventDefault(); closeSearch(); }
  else if (ev.key === "Enter") { ev.preventDefault(); nav.findInPageAction($("#find-input").value, ev.shiftKey ? "back" : "forward"); }
});
$("#find-prev").onclick = () => nav.findInPageAction($("#find-input").value, "back");
$("#find-next").onclick = () => nav.findInPageAction($("#find-input").value, "forward");
$("#find-close").onclick = closeSearch;
$("#find-prev").replaceChildren(icon("up")); $("#find-next").replaceChildren(icon("down")); $("#find-close").replaceChildren(icon("close"));
nav.onOpenSearch(openSearch);
nav.onSearchResult(r => { $("#find-count").textContent = r.total ? `${r.enabled}/${r.total}` : ($("#find-input").value ? "0" : ""); });
let searchTabOf = null;   // switching tabs closes the search (the search was for the other page)

// ---------------------------------------------------------------- downloads
let D = [];
const mb = b => b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";
function renderDownloads(list) {
  D = list;
  $("#downloads-panel").replaceChildren(...D.map(d => el("div", { className: "download " + d.state, title: d.state === "completed" ? tr("Show in folder") : d.name,
    onclick: () => d.state === "completed" ? nav.showDownload(d.id) : d.state === "downloading" && nav.cancelDownload(d.id) },
    el("div", { className: "download-name", textContent: d.name }),
    el("div", { className: "download-info", textContent: d.state === "downloading" ? tr("{0}{1} · click to cancel", mb(d.received), d.total ? tr(" of {0}", mb(d.total)) : "") : d.state === "completed" ? tr("{0} · click to show in folder", mb(d.received)) : d.state === "cancelled" ? "cancelled" : "failed" }),
    d.state === "downloading" && d.total ? el("div", { className: "bar" }, el("div", { style: `width:${Math.round(100 * d.received / d.total)}%` })) : null)));
  render(E);   // updates the footer button
}
let currentLanguage = "en", currentLogo = "";
function applyConfig({ settings, css, errors, language, catalog, logo, factory }) {
  const previousLayout = document.body.dataset.tabLayout;
  if (typeof factory === "boolean" && factory !== currentFactory) { currentFactory = factory; render(E); }   // the footer shows when it is on
  if ((logo || "") !== currentLogo) { currentLogo = logo || ""; render(E); }   // the logo (a data: URL from the main process) changed
  if (language && language !== currentLanguage) { currentLanguage = language; setCatalog(catalog); translatePageAssistant(); render(E); if (!$("#palette").hidden) renderList(); }   // the language changed: static texts and everything drawn from state are redone
  if (settings) { currentSettings = settings; document.body.dataset.tabLayout = settings.tab_layout; if (settings.tab_layout !== "arc" && (peekWanted || isPeeking())) finishPeek(); document.body.dataset.favoritesView = settings.favorites_view === "list" ? "list" : "icons"; }
  if (settings) $("#quick-links").replaceChildren(...(Array.isArray(settings.quick_links) ? settings.quick_links : []).map(l => el("button", { className: "quick-link", title: l.title, onclick: () => nav.open(l.url, "new") }, initial({ title: l.title, url: l.url }), el("span", { className: "quick-title", textContent: l.title }))));   // buttons the person (or the agent) listed in settings.json
  $("#bookmark-root-label").textContent = tr("Favorites root");
  $("#pinned-label").textContent = tr("Pinned tabs");
  const bookmarkEmpty = $(".bookmark-empty");
  if (bookmarkEmpty) bookmarkEmpty.textContent = tr("No bookmarks yet");
  placeBookmarkPanel();
  if (previousLayout && previousLayout !== document.body.dataset.tabLayout)
    setBookmarkPanel(document.body.dataset.tabLayout === "arc" && !document.body.classList.contains("sidebar-collapsed") && bookmarkSideOpen, false);
  $("#user-style").textContent = css || "";
  const x = $("#error"); x.hidden = !(errors && errors.length); x.textContent = (errors || []).join("\n");
  measureArea();   // changing the layout changes where the tab's page must be drawn
}
// The main process draws the page on top of #content: tell it where that rectangle is.
// (DOMRect does not cross the secure bridge: it loses the fields. That is why a plain object goes.)
// (Without requestAnimationFrame: it stands still with the window covered, and getBoundingClientRect already forces the layout.)
let lastArea;
function measureArea() {
  const { x, y, width, height } = $("#content").getBoundingClientRect();
  if (lastArea && x === lastArea.x && y === lastArea.y && width === lastArea.width && height === lastArea.height) return;
  const area = { x, y, width, height };
  nav.area(area);
  lastArea = area;
}

// ---------------------------------------------------------------- command bar
let mode = "new", selected = 0, items = [], suggestions = [], favs = [], sitePerm = { host: "", n: 0 }, pluginCmds = [], pluginPanels = [], pluginList = [], importSources = [], termList = { items: [], refused: [] }, boostList = { items: [], refused: [] }, archiveList = [], notesListState = [], requireApprovalState = false;   // suggestions = history that matches what was typed
let paletteSession = 0, request = 0, siteRequest = 0;
const searchesAddresses = () => mode === "new" || mode === "current";
function fetchSuggestions() {
  if (!searchesAddresses()) return;
  const q = $("#palette-input").value.trim(), n = ++request;
  const receive = apply => results => {
    if (n !== request || $("#palette").hidden) return;
    apply(results); renderList();
  };
  nav.bookmarks(q).then(receive(r => { favs = r; }));
  nav.history(q).then(receive(r => { suggestions = r; }));
}
function refreshPaletteSite() {
  if (!searchesAddresses() || $("#palette").hidden) return;
  const n = ++siteRequest, session = paletteSession;
  sitePerm = { host: "", n: 0 };
  nav.sitePermissions().then(r => {
    if (n !== siteRequest || session !== paletteSession) return;
    sitePerm = r; renderList();
  });
}
function fetchPaletteContext() {
  const session = paletteSession;
  const receive = (pending, apply) => pending.then(r => {
    if (session !== paletteSession) return;
    apply(r); renderList();
  });
  if (searchesAddresses()) {
    receive(nav.pluginCommands(), r => { pluginCmds = r; });
    receive(nav.listPluginPanels(), r => { pluginPanels = r; });
    refreshPaletteSite();
  }
  if (mode === "notes" || searchesAddresses()) receive(nav.notesListState(), r => { notesListState = r; });
  if (mode === "file") receive(nav.archiveList(), r => { archiveList = r; });
  if (mode === "boosts") receive(nav.boostsGetList(), r => { boostList = r; });
  if (mode === "terminals") receive(nav.terminalList(), r => { termList = r; });
  if (mode === "import") receive(nav.importDiscover(), r => { importSources = r; });
  if (mode === "plugins") receive(nav.listPlugins(), r => { pluginList = r; });
}
let paletteShotId;
function setPaletteShot(shot) {
  document.documentElement.style.setProperty("--page-shot", /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(shot) ? `url(${shot})` : "none");   // the blurred picture of the page behind the command bar
}
function openPalette(m, prefix = "", shot = "", id) {
  ++paletteSession; ++request;
  paletteShotId = id;
  setPaletteShot(shot);
  mode = m;
  const a = E.tabs.find(x => x.id === E.active);
  $("#palette").hidden = false;
  nav.palette(true);   // hides the page (the native view would cover this screen)
  $("#palette-input").placeholder = m === "split" ? tr("Pick the other page or type an address") : m === "plugin-install" ? tr("Paste the Git HTTPS address") : m === "notes" ? tr("Type a note and press Enter to save (or pick one to open)") : m === "file" ? tr("Archived tabs: pick one to reopen") : m === "boosts" ? tr("Boosts: per-site styles") : m === "terminals" ? tr("Pick a terminal") : m === "agent" ? tr("Describe what you want to change in the browser") : m === "import" ? tr("Choose where to import from") : m === "plugins" ? tr("Filter plugins") : m === "new-space" ? tr("Name of the new space") : tr("Search, type an address or a command");
  $("#palette-input").value = prefix || (m === "current" && a && a.url !== "about:blank" ? a.url : "");
  selected = 0;
  suggestions = []; favs = []; sitePerm = { host: "", n: 0 };
  notesListState = []; pluginCmds = []; pluginPanels = []; archiveList = [];
  termList = { items: [], refused: [] }; boostList = { items: [], refused: [] }; importSources = []; pluginList = [];
  renderList();
  $("#palette-input").focus(); $("#palette-input").select();
  fetchSuggestions(); fetchPaletteContext();
}
function closePalette() { ++paletteSession; paletteShotId = undefined; $("#palette").hidden = true; nav.palette(false); document.documentElement.style.removeProperty("--page-shot"); }
function computeItems() {
  const q = $("#palette-input").value.trim(), ql = q.toLowerCase(), r = [];
  const currentTab = E.tabs.find(x => x.id === E.active);
  const spaceName = (E.spaces.find(x => x.id === E.space) || {}).name;
  if (mode === "notes") {   // typed text becomes a note (Enter); the list below searches and opens the existing ones
    const pag = E.tabs.find(a => a.id === E.active);
    if (q) {
      r.push({ label: tr("Save note: «{0}»", q.length > 60 ? q.slice(0, 60) + "…" : q), hint: "Enter", note: true, f: () => nav.notesCreate(q).then(x => showNotice(tr("Notes"), x.ok ? tr("note saved") : x.error)) });
      if (pag && /^https?:/.test(pag.url)) r.push({ label: tr("Save note with the current page"), hint: domain(pag.url), note: true, f: () => nav.notesCreate(q, { url: pag.url, title: pag.title }).then(x => showNotice(tr("Notes"), x.ok ? tr("note saved with the page address") : x.error)) });
    }
    for (const n of notesListState.filter(n => !q || `${n.title}\n${n.text}`.toLowerCase().includes(ql)).slice(0, 30)) r.push({ label: n.title, hint: n.name.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2}).*/, "$3/$2/$1 $4:$5"), note: true, f: () => openNote(n) });
    if (!r.length) r.push({ label: tr("No notes yet: type a text and press Enter"), hint: "", info: true, f: () => {} });
    return r;
  }
  if (mode === "file") {
    for (const x of archiveList.filter(x => !q || tr("{0} {1}", x.title, x.url).toLowerCase().includes(ql)).slice(0, 50)) r.push({ label: x.title, hint: `${domain(x.url) || x.url} · ${new Date(x.at).toLocaleDateString(currentLanguage)}`, filePath: true, f: () => nav.archiveReopen(x.url, x.at).then(y => { if (!y.ok) showNotice(tr("Archive"), y.error); }) });
    if (archiveList.length) r.push({ label: tr("Empty the archive"), hint: tr("{0} tab(s); it only removes them from the list, nothing else", archiveList.length), info: false, f: () => nav.archiveClear().then(() => showNotice(tr("Archive"), tr("archive emptied"))) });
    else r.push({ label: tr("No archived tabs. To archive idle tabs, ask the agent (spark) to turn on settings.archive_after_hours"), hint: "", info: true, f: () => {} });
    return r;
  }
  if (mode === "boosts") {   // CSS per site: the agent proposes it in boosts.json, it only applies after YOUR review
    for (const b of boostList.items.filter(x => !q || x.name.toLowerCase().includes(ql) || x.sites.some(s => s.includes(ql)))) {
      const sites = b.sites.join(", ");
      if (b.state === "automatic") { r.push({ label: tr("Turn off «{0}»", b.name), hint: tr("on · {0}", sites), boost: true, f: () => nav.boostsToggle(b.name, false).then(x => showNotice("Boost", x.ok ? tr("«{0}» turned off", b.name) : x.error)) }); continue; }
      if (b.state === "disabled") { r.push({ label: tr("Turn on «{0}»", b.name), hint: tr("off · {0}", sites), boost: true, f: () => nav.boostsToggle(b.name, true).then(x => showNotice("Boost", x.ok ? tr("«{0}» turned on", b.name) : x.error)) }); continue; }
      if (b.state === "approved" || b.state === "orphan") r.push({ label: tr("Turn off «{0}»", b.name), hint: `${b.state === "orphan" ? tr("on (no longer in boosts.json) · ") : tr("on · ")}${sites}`, boost: true, f: () => nav.boostsRevoke(b.id).then(() => showNotice("Boost", tr("«{0}» turned off", b.name))) });
      else r.push({ label: `${b.state === "changed" ? tr("The boost changed: review and turn on") : tr("Review and turn on")} «${b.name}»…`, hint: sites, boost: true, f: () => nav.boostsPrepare(b.name).then(openBoostApproval) });
    }
    for (const x of boostList.refused) r.push({ label: `boosts.json: ${x.name ? "«" + x.name + "»: " : ""}${x.reason}`, hint: tr("refused"), info: true, f: () => {} });
    if (!r.length) r.push({ label: tr("No boosts yet: ask the agent (spark), for example «a boost that puts example.com in reading mode»"), hint: "", info: true, f: () => {} });
    return r;
  }
  if (mode === "terminals") {   // approved ones open; the others need YOUR approval of the exact command first
    for (const t of termList.items.filter(x => !q || x.name.toLowerCase().includes(ql))) {
      if (termList.automatic && t.state !== "approved") { r.push({ label: tr("Open terminal «{0}»", tr(t.name)), hint: t.origin === "terminals.json" ? tr("proposed in terminals.json") : tr("from the browser"), term: true, f: () => nav.terminalOpenDirect(t.key).then(x => { if (!x.ok) showNotice("Terminal", x.error); }) }); continue; }
      if (t.state === "approved") { r.push({ label: tr("Open terminal «{0}»", tr(t.name)), hint: t.openCount ? tr("{0} open", t.openCount) : "approved", term: true, f: () => nav.terminalOpen(t.profileId).then(x => { if (!x.ok) showNotice("Terminal", x.error); }) });
        r.push({ label: tr("   Revoke the approval of «{0}»", tr(t.name)), hint: "", f: () => nav.terminalRevoke(t.profileId).then(() => showNotice("Terminal", tr("approval of «{0}» revoked", tr(t.name)))) }); }
      else r.push({ label: `${t.state === "changed" ? tr("The command changed: review and approve") : tr("Review and approve")} «${tr(t.name)}»…`, hint: t.origin === "terminals.json" ? tr("proposed in terminals.json") : tr("from the browser"), term: true, f: () => nav.terminalPrepare(t.key).then(openTerminalApproval) });
    }
    for (const x of termList.refused) r.push({ label: `terminals.json: ${x.name ? "«" + x.name + "»: " : ""}${x.reason}`, hint: tr("refused"), info: true, f: () => {} });
    return r;
  }
  if (mode === "agent") { if (q) r.push({ label: tr("Ask the agent: «{0}»", q), hint: "Enter", agent: true, f: () => askAgent(q) }); return r; }
  if (mode === "import") {   // lists only what EXISTS (nothing has been read yet); reading a source only happens when you pick it, and even then nothing is imported before your OK
    for (const f of importSources.filter(x => !q || x.name.toLowerCase().includes(ql))) r.push({ label: tr("Read bookmarks and history from {0}", f.name), hint: tr("only reads a copy"), f: () => nav.importRead(f.id).then(openImportReview) });
    if (!q || "arc".includes(ql)) r.push({ label: tr("Import from Arc, choosing the file…"), hint: tr("Arc Data Export.md or StorableSidebar.json"), f: () => nav.chooseArcExport().then(openImportReview) });
    if (!importSources.length) r.push({ label: tr("No browser found in the usual places"), hint: "", info: true, f: () => {} });
    return r;
  }
  if (mode === "plugin-install") {   // the review (permissions, commit, files) comes BEFORE any installation
    if (/^https:/i.test(q)) r.push({ label: tr("Review the plugin «{0}»", q), hint: tr("Enter · nothing is installed yet"), f: () => nav.installPlugin(q).then(openReview) });
    r.push({ label: tr("Choose a plugin folder…"), f: () => nav.choosePluginFolder().then(openReview) });
    return r;
  }
  if (mode === "plugins") {
    for (const p of pluginList.filter(x => !q || tr("{0} {1}", x.name, x.id).toLowerCase().includes(ql))) {
      const state = p.status === "ok" ? (p.enabled ? "active" : "disabled") : p.status === "modified" ? tr("MODIFIED: turned off until you review") : p.status;
      r.push({ label: tr("{0} {1}", p.name, p.version), hint: `${state} · ${p.permissions.map(x => x.name).join(", ") || tr("no permissions")}`, info: true, f: () => {} });
      if ((p.commands || []).length) r.push({ label: tr("   Commands: {0}", p.commands.join(" · ")), hint: tr("open the + and type the name"), info: true, f: () => {} });
      if (p.folder) r.push({ label: tr("   Folder: {0}", p.folder), hint: "", info: true, f: () => {} });
      if (p.status === "modified") r.push({ label: tr("   Review the changes to «{0}»", p.name), hint: "Enter", f: () => nav.pluginAction(p.id, "review").then(openReview) });
      else if (p.status === "ok") r.push({ label: `   ${p.enabled ? tr("Disable") : tr("Enable")} «${p.name}»`, hint: "", f: () => nav.pluginAction(p.id, p.enabled ? "disable" : "enable") });
      if (p.origin && p.status !== "missing") r.push({ label: tr("   Update «{0}» (reviews what changed)", p.name), hint: p.origin.slice(0, 40), f: () => nav.pluginAction(p.id, "update").then(openReview) });
      r.push({ label: tr("   Uninstall «{0}»", p.name), hint: tr("goes to plugins/.removed"), f: () => nav.pluginAction(p.id, "uninstall").then(x => { if (!x.ok) showNotice(tr("Plugin"), x.error); }) });
    }
    if (!pluginList.length) r.push({ label: tr("No plugins installed"), hint: "", info: true, f: () => {} });
    return r;
  }
  if (mode === "new-space") { if (q) r.push({ label: tr("Create space «{0}»", q), hint: "Enter", f: () => nav.newSpace(q) }); return r; }   // the + button of the footer only creates spaces: no tabs, no searches, no commands
  if (mode === "split") {   // pick the second page of the split view
    if (q) r.push({ label: tr("Open «{0}» to the side", q), hint: "Enter", f: () => nav.open(q, "split") });
    for (const a of E.tabs.filter(x => x.id !== E.active && x.space === E.space && (!q || tr("{0} {1}", x.title, x.url).toLowerCase().includes(ql))).slice(0, 8)) r.push({ label: tr("Split with {0}", a.title || a.url), hint: tr("tab"), tabItem: a, f: () => nav.split(a.id) });
    return r;
  }
  if (/^priv/i.test(q)) r.push({ label: tr("New private space"), hint: "⌘/Ctrl+Alt+N", f: () => nav.newPrivateSpace() });
  const isNewSpace = /^space\s/i.test(q);
  if (isNewSpace) r.push({ label: tr("Create space «{0}»", q.replace(/^space\s+/i, "")), hint: "Enter", f: () => nav.newSpace(q.replace(/^space\s+/i, "")) });
  else if (q) r.push({ label: `${mode === "current" ? tr("Go to") : tr("Open")} «${q}»`, hint: "Enter", f: () => nav.open(q, mode) });
  if (q && !isNewSpace) for (const sp of E.spaces.filter(x => x.id !== E.space && x.name.toLowerCase().includes(ql))) r.push({ label: tr("Switch to space «{0}»", sp.name), hint: tr("space"), spaceItem: true, f: () => nav.selectSpace(sp.id) });   // typing a space name finds it
  if (q.length >= 3 && !isNewSpace) r.push({ label: tr("Ask the agent: «{0}»", q), hint: tr("changes the browser · ⌘/Ctrl+Enter"), agent: true, f: () => askAgent(q) });   // the "+" also works for asking for a change
  const tabs = E.tabs.filter(a => a.id !== E.active && (!q || tr("{0} {1}", a.title, a.url).toLowerCase().includes(ql)));
  for (const a of tabs.slice(0, 6)) r.push({ label: a.title || a.url, hint: (E.spaces.find(x => x.id === a.space)?.name === spaceName ? "" : (E.spaces.find(x => x.id === a.space) || {}).name) || "tab", tabItem: a, f: () => nav.selectTab(a.id) });
  if (q.length >= 2 && !isNewSpace) for (const n of notesListState.filter(n => `${n.title}\n${n.text}`.toLowerCase().includes(ql)).slice(0, 3)) r.push({ label: n.title, hint: tr("note"), note: true, f: () => openNote(n) });   // a saved note shows up when you search for it
  const openOnes = new Set(E.tabs.map(a => a.url));
  for (const m of favs.filter(m => !openOnes.has(m.url)).slice(0, 4)) r.push({ label: m.title || m.url, hint: tr("bookmark · ") + (m.folder || domain(m.url)), fav: true, f: () => nav.open(m.url, mode) });
  const favNodes = new Set(favs.map(m => m.url));
  for (const h of suggestions.filter(h => !openOnes.has(h.url) && !favNodes.has(h.url)).slice(0, 5)) r.push({ label: h.title || h.url, hint: domain(h.url), hist: true, f: () => nav.open(h.url, mode) });
  for (const p of pluginPanels.filter(p => !q || tr("{0} {1}", p.title, p.pluginName).toLowerCase().includes(ql))) r.push({ label: tr("Panel: {0}", p.title), hint: `plugin · ${p.pluginName}`, isPlugin: true, f: () => nav.openPluginPanel(p.plugin, p.id).then(x => { if (!x.ok) showNotice(p.pluginName, x.error); }) });
  for (const c of pluginCmds.filter(c => !q || c.title.toLowerCase().includes(ql))) r.push({ label: c.title, hint: `plugin · ${c.pluginName}`, isPlugin: true, f: () => nav.runCommand(c.plugin, c.id).then(x => { if (!x.ok) showNotice(c.pluginName, x.error); }) });
  const actions = [
    { label: tr("Security settings…"), f: () => openSettings() },
    { label: tr("Check for updates…"), f: () => checkUpdatesNow() },
    ...(E.spaces.filter(x => !x.private).length > 1 ? E.spaces.filter(x => !x.private).map(x => ({ label: tr("Delete space «{0}»…", x.name), f: () => openSpaceDelete(x) })) : []),
    { label: tr("How to use Ownbrowse…"), f: () => nav.action("welcome") },
    { label: tr("Bookmarks"), quick: true, f: () => nav.action("bookmarks-page") },
    { label: tr("Passwords…"), f: () => openPasswords() },
    { label: tr("Notes…"), f: () => openPalette("notes") },
    { label: tr("Archived tabs…"), f: () => openPalette("file") },
    { label: tr("Boosts: per-site styles…"), f: () => openPalette("boosts") },
    { label: tr("New terminal…"), f: () => openPalette("terminals") },
    { label: tr("Ask the agent for a change…"), f: () => openPalette("agent") },
    { label: tr("Import from another browser…"), f: () => openPalette("import") },
    { label: tr("Install plugin…"), f: () => openPalette("plugin-install") },
    { label: tr("Manage plugins…"), f: () => openPalette("plugins") },
    { label: tr("New tab"), quick: true, f: () => nav.newTab() },
    { label: tr("Reopen closed tab"), quick: true, f: () => nav.action("reopen-tab") },
    ...((currentTab?.kind || "page") === "page" ? [{ label: currentTab?.isBookmarked ? tr("Remove this page from bookmarks") : tr("Bookmark this page"), f: () => nav.bookmarkPage() }] : []),
    { label: tr("Clear the history"), f: () => nav.clearHistory() },
    ...(sitePerm.n ? [{ label: tr("Revoke the permissions of {0}", sitePerm.host), f: () => nav.revokePermissions() }] : []),
    ...(canFloat(currentTab, E.spaces.find(s => s.id === E.space)) ? [{ label: tr("Open in floating window"), f: () => nav.floatingTab(currentTab.id) }] : []),
    { label: tr("Split the screen…"), f: () => openPalette("split") },
    ...(E.splitView ? [{ label: tr("Exit split view"), f: () => nav.exitSplitView() }] : []),
    { label: currentTab?.pinned ? tr("Unpin this tab") : tr("Pin this tab"), f: () => currentTab && nav.pin(currentTab.id) },
    { label: tr("Close this tab"), f: () => currentTab && nav.closeTabAction(currentTab.id) },
    { label: tr("Reload"), f: () => nav.action("reload") },
    { label: tr("Inspect the browser interface"), f: () => nav.action("inspect-interface") },
  ];
  const updateActions = updateInfo ? [
    { label: updateLabel(), hint: codeReady() ? tr("downloads only the code, asks you to restart") : tr("Full installer required"), f: () => updateNow() },
    { label: tr("Update available: {0} (see what is new)", updateInfo.version), hint: tr("opens the release page"), f: () => nav.updateOpen() },
  ] : [];
  const visibleActions = q ? [...updateActions, ...actions].filter(x => x.label.toLowerCase().includes(ql)) : [...actions.filter(x => x.quick), ...updateActions];
  for (const x of visibleActions) r.push({ ...x, hint: tr("command") });
  return r;
}
function renderList() {
  items = computeItems();
  selected = Math.min(selected, Math.max(0, items.length - 1));
  $("#palette-list").replaceChildren(...items.map((it, i) => el("li", { className: i === selected ? "sel" : "", onmousemove: () => { if (selected !== i) { selected = i; renderList(); } }, onclick: () => run(i) },
    it.tabItem ? favicon(it.tabItem) : icon(it.label.startsWith(tr("Create space")) || it.spaceItem ? "space" : it.note ? "plus" : it.filePath ? "clock" : it.boost ? "spark" : it.term ? "terminal" : it.agent ? "spark" : it.isPlugin ? "plus" : it.fav ? "star" : it.hist ? "clock" : it.hint === "command" ? "plus" : "search"),
    el("span", { className: "label", textContent: it.label }), el("span", { className: "hint", textContent: it.hint || "" }))));
}
function run(i) { const it = items[i]; if (!it) return; closePalette(); it.f(); }
$("#palette-input").addEventListener("input", () => { selected = 0; renderList(); fetchSuggestions(); });
$("#palette-input").addEventListener("keydown", ev => {
  if (ev.key === "Escape") { ev.preventDefault(); closePalette(); }
  else if (ev.key === "ArrowDown") { ev.preventDefault(); selected = (selected + 1) % Math.max(1, items.length); renderList(); }
  else if (ev.key === "ArrowUp") { ev.preventDefault(); selected = (selected - 1 + items.length) % Math.max(1, items.length); renderList(); }
  else if (ev.key === "Enter") { ev.preventDefault(); const archiveMod = (ev.metaKey || ev.ctrlKey) ? items.findIndex(x => x.agent) : -1; run(archiveMod >= 0 ? archiveMod : selected); }   // Cmd/Ctrl+Enter: asks the agent directly
});
$("#palette").addEventListener("mousedown", ev => { if (ev.target === $("#palette")) closePalette(); });   // clicking outside closes

// ---------------------------------------------------------------- ligacoes
for (const [id, name] of [["#back-collapsed", "back"], ["#forward-collapsed", "forward"], ["#back", "back"], ["#forward", "forward"], ["#reload", "reload"], ["#back2", "back"], ["#forward2", "forward"], ["#reload2", "reload"]]) {
  $(id).replaceChildren(icon(name)); $(id).onclick = () => nav.action(name);
}
for (const [id, ic, mode] of [["#notes", "note", "notes"], ["#notes2", "note", "notes"], ["#terminal", "terminal", "terminals"], ["#terminal2", "terminal", "terminals"], ["#edit", "spark", "agent"], ["#edit2", "spark", "agent"], ["#config", "gear", "config"], ["#config2", "gear", "config"]]) { $(id).replaceChildren(icon(ic)); $(id).onclick = () => mode === "config" ? openSettings() : openPalette(mode); }
// Collapsible sidebar (arc layout): the choice is a per-person convenience kept in ui.json (main process).
const syncWindowButtons = () => nav.windowButtons(!document.body.classList.contains("sidebar-collapsed") || document.body.classList.contains("sidebar-peek"));   // the macOS window buttons go away with the sidebar
nav.onNativeFullscreen(fullscreen => document.body.classList.toggle("native-fullscreen", fullscreen));
function setSidebar(collapsed) {
  const arc = document.body.dataset.tabLayout === "arc";
  const wasCollapsed = document.body.classList.contains("sidebar-collapsed");
  document.body.classList.toggle("sidebar-collapsed", collapsed);
  $("#sidebar-reveal").hidden = !collapsed;
  placeBookmarkPanel();
  if (arc && collapsed !== wasCollapsed) setBookmarkPanel(!collapsed && bookmarkSideOpen, false);
  nav.uiSet({ sidebarCollapsed: collapsed });
  if (peekWanted || isPeeking()) { measureArea(); finishPeek(); }
  else syncWindowButtons();
}
const toggleSidebar = () => { if (document.body.dataset.tabLayout === "arc") setSidebar(!document.body.classList.contains("sidebar-collapsed")); };
for (const id of ["#sidebar-toggle", "#sidebar-reveal"]) { $(id).replaceChildren(icon("sidebar")); $(id).onclick = toggleSidebar; }
nav.onToggleSidebar(toggleSidebar);
nav.onUpdate(i => { updateInfo = i; });
nav.updateState().then(s => { updateInfo = s.info; });
// Resizable sidebar: drag the edge, double-click for the default. The width is a per-person convenience (ui.json), kept within limits.
const SIDEBAR_MAX = 560, sidebarMin = () => document.body.classList.contains("mac") ? 250 : 180;   // on macOS the 4 top buttons must fit beside the window buttons (read late: "mac" is set when the main process answers)
function setSidebarWidth(px) {
  const style = document.documentElement.style;
  if (px === null) style.removeProperty("--sidebar-width");
  else style.setProperty("--sidebar-width", `${Math.min(SIDEBAR_MAX, Math.max(sidebarMin(), Math.round(px)))}px`);
  measureArea();   // the native view must move even when Chromium doesn't deliver a resize observer callback
}
{ const r = $("#sidebar-resizer");
  r.addEventListener("pointerdown", ev => { r.setPointerCapture(ev.pointerId); document.body.classList.add("resizing"); });
  r.addEventListener("pointermove", ev => { if (document.body.classList.contains("resizing")) setSidebarWidth(ev.clientX); });
  const stop = () => { if (!document.body.classList.contains("resizing")) return; document.body.classList.remove("resizing"); nav.uiSet({ sidebarWidth: parseInt(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"), 10) }); };
  r.addEventListener("pointerup", stop); r.addEventListener("pointercancel", stop);
  r.addEventListener("dblclick", () => { setSidebarWidth(null); nav.uiSet({ sidebarWidth: null }); }); }
// Collapsed: the mouse at the left edge shows the sidebar for a moment (it goes away when the mouse leaves it).
let peekTimer, outTimer, peekRequest = 0, peekWanted = false;
const isPeeking = () => document.body.classList.contains("sidebar-peek");
const showPeek = async () => {
  clearTimeout(peekTimer);
  clearTimeout(outTimer);
  document.body.classList.remove("sidebar-peek-out");
  if (peekWanted) return;
  peekWanted = true;
  if (isPeeking()) { syncWindowButtons(); return; }
  const request = ++peekRequest;
  const shot = await nav.peek(true);
  if (request !== peekRequest) return;
  if (shot === null) { peekWanted = false; return; }
  document.documentElement.style.setProperty("--peek-shot", /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(shot) ? `url(${shot})` : "none");
  document.body.classList.add("sidebar-peek");
  setTimeout(() => { if (request === peekRequest) syncWindowButtons(); }, 70);   // native buttons cannot slide with the sidebar
};
const finishPeek = () => {
  ++peekRequest;
  peekWanted = false;
  clearTimeout(peekTimer);
  clearTimeout(outTimer);
  document.body.classList.remove("sidebar-peek", "sidebar-peek-out");
  document.documentElement.style.removeProperty("--peek-shot");
  syncWindowButtons();
  nav.peek(false);
};
const endPeek = () => {
  if (!isPeeking()) { finishPeek(); return; }
  if (!peekWanted) return;
  ++peekRequest;
  peekWanted = false;
  document.body.classList.add("sidebar-peek-out");
  nav.windowButtons(false);
  outTimer = setTimeout(finishPeek, 170);
};
const peek = on => {
  clearTimeout(peekTimer);
  if (on && document.body.dataset.tabLayout === "arc" && (bookmarkPanel.hidden || !document.body.classList.contains("sidebar-collapsed"))) showPeek();
  else if (peekWanted) peekTimer = setTimeout(endPeek, 350);
};
$("#sidebar-edge").addEventListener("mouseenter", () => peek(true));
$("#sidebar").addEventListener("mouseenter", () => { if (document.body.classList.contains("sidebar-peek")) peek(true); });
$("#sidebar").addEventListener("mouseleave", () => peek(false));
document.documentElement.addEventListener("mouseleave", () => peek(false));
$("#pill").onclick = $("#pill2").onclick = () => openPalette("current");
for (const id of ["#star", "#star2"]) {
  $(id).replaceChildren(icon("star"));
  $(id).onclick = () => nav.bookmarkPage();
}
// ---------------------------------------------------------------- page assistant
const assistantPanel = $("#page-assistant"), assistantToggles = [...document.querySelectorAll(".assistant-toggle")];
const assistantQuestion = $("#assistant-question"), assistantResult = $("#assistant-result"), assistantTrail = $("#assistant-trail");
const assistantKey = $("#assistant-key"), assistantKeySettings = $("#assistant-key-settings");
let assistantSuggestion;
let assistantBusy = false, assistantHasKey = false, assistantAvailable = false, assistantRequest = 0, assistantTrigger;
function translatePageAssistant() {
  $("#assistant-title").textContent = tr("Page assistant");
  $("#assistant-disclosure").textContent = tr("Ask and Navigate send your question, visible text and selection from this tab to OpenAI. Navigate can also read the public HTML of up to two pages on the same site without using this tab’s sign-in session or running site scripts or styles. It sends extracted text and link labels to OpenAI. This text may differ from what the browser displays.");
}
function assistantButtons() {
  const disabled = !assistantHasKey || !assistantAvailable || assistantBusy || !assistantQuestion.value.trim();
  $("#assistant-ask").disabled = $("#assistant-navigate").disabled = disabled;
  $("#assistant-stop").disabled = !assistantBusy;
}
function updateAssistant(progress) {
  assistantBusy = progress.phase === "busy";
  assistantSuggestion = progress.suggestion;
  $("#assistant-open-page").hidden = !assistantSuggestion;
  assistantResult.textContent = progress.text;
  assistantTrail.replaceChildren(...progress.trail.map(url => el("li", { textContent: url })));
  assistantTrail.hidden = !progress.trail.length;
  assistantButtons();
}
function closePageAssistant(restoreFocus = false) {
  if (assistantPanel.hidden) return;
  ++assistantRequest;
  assistantPanel.hidden = true;
  assistantKey.value = "";
  assistantQuestion.value = "";
  for (const button of assistantToggles) button.setAttribute("aria-expanded", "false");
  updateAssistant({ text: "", trail: [] });
  void nav.pageAssistant("close");
  if (restoreFocus) assistantTrigger?.focus();
}
function refreshPageAssistant(changedTab) {
  const tab = E.tabs.find(tab => tab.id === E.active);
  const eligible = tab?.kind === "page" && /^https?:\/\//i.test(tab.url) && !tab.failure &&
    E.floating !== tab.id && Number.isSafeInteger(E.assistantDocument) && !E.spaces.find(space => space.id === tab.space)?.private;
  assistantAvailable = eligible && !tab.loading;
  if (changedTab || !eligible) {
    if (assistantPanel.hidden) ++assistantRequest;
    else closePageAssistant();
  }
  for (const button of assistantToggles) button.hidden = !eligible;
  assistantButtons();
}
for (const button of assistantToggles) {
  button.replaceChildren(icon("spark"));
  button.onclick = async () => {
    if (!assistantPanel.hidden) { closePageAssistant(true); return; }
    if (isPeeking() || peekWanted) finishPeek();
    const request = ++assistantRequest;
    const configured = await nav.pageAssistant("status");
    if (request !== assistantRequest || typeof configured !== "boolean") return;
    assistantTrigger = button;
    assistantHasKey = configured;
    assistantKeySettings.hidden = configured;
    $("#assistant-key-status").textContent = "";
    assistantPanel.hidden = false;
    for (const toggle of assistantToggles) toggle.setAttribute("aria-expanded", "true");
    assistantButtons();
    (configured ? assistantQuestion : assistantKey).focus();
  };
}
$("#assistant-close").replaceChildren(icon("close"));
$("#assistant-close").onclick = () => closePageAssistant(true);
$("#assistant-configure").onclick = () => {
  assistantKeySettings.hidden = !assistantKeySettings.hidden;
  assistantKey.value = "";
  if (!assistantKeySettings.hidden) assistantKey.focus();
};
$("#assistant-key-save").onclick = async () => {
  const value = assistantKey.value.trim(), request = assistantRequest;
  assistantKey.value = "";
  const result = await nav.pageAssistant("key", value);
  if (request !== assistantRequest) return;
  const saved = result === "saved" || result === "memory";
  assistantHasKey ||= saved;
  if (saved) { assistantKeySettings.hidden = true; assistantQuestion.focus(); }
  $("#assistant-key-status").textContent = result === "saved" ? tr("OpenAI key saved.") : result === "memory"
    ? tr("Secure storage is unavailable. The key will be kept until you quit.")
    : tr("Could not save the OpenAI key.");
  assistantButtons();
};
assistantQuestion.oninput = assistantButtons;
async function startPageAssistant(mode) {
  const tab = E.tabs.find(tab => tab.id === E.active);
  if (!tab || !assistantAvailable || assistantBusy || !assistantHasKey) return;
  const request = ++assistantRequest;
  assistantBusy = true;
  assistantButtons();
  const result = await nav.pageAssistant("start", mode, assistantQuestion.value, tab.id, tab.url, E.assistantDocument);
  if (request !== assistantRequest || result === "started") return;
  if (result === "key") {
    assistantHasKey = false;
    assistantKeySettings.hidden = false;
    assistantKey.focus();
  }
  updateAssistant({ text: result === "key" ? tr("Configure an OpenAI key to continue.") : tr("The page is unavailable. Try again when it finishes loading."), trail: [] });
}
$("#assistant-ask").onclick = () => startPageAssistant("ask");
$("#assistant-navigate").onclick = () => startPageAssistant("navigate");
$("#assistant-stop").onclick = () => { void nav.pageAssistant("stop"); };
$("#assistant-open-page").onclick = () => {
  if (assistantSuggestion) void nav.pageAssistant("open", E.active, assistantSuggestion);
};
nav.onPageAssistant(progress => {
  if (!assistantPanel.hidden && progress.tab === E.active) updateAssistant(progress);
});
translatePageAssistant();

new ResizeObserver(measureArea).observe($("#content"));
nav.onTabsChanged(e => {
  const before = E;
  if ((peekWanted || isPeeking()) && (before.active !== e.active || before.space !== e.space)) finishPeek();
  render(e);
  if (!$("#palette").hidden && searchesAddresses() && (before.active !== e.active || before.space !== e.space
    || before.tabs.find(a => a.id === before.active)?.url !== e.tabs.find(a => a.id === e.active)?.url)) {
    // Never offer a permission action for the site that just lost focus.
    refreshPaletteSite(); renderList();
  }
});
nav.onConfigChanged(applyConfig);
nav.onDownloadsChanged(renderDownloads);
nav.onOpenPalette((m, shot, id) => openPalette(m, "", shot, id));
nav.onPaletteShot((id, shot) => {
  if (id === null) paletteShotId = undefined;
  if ((id === null || id === paletteShotId) && !$("#palette").hidden) setPaletteShot(shot);
});
nav.onOpenSettings(() => openSettings());
nav.onOpenPasswords(() => openPasswords());

// ---------------------------------------------------------------- passwords: the bar in the sidebar (save / update / fill) and the manager. The page never sees any of it.
let pwBar = null;
nav.onPasswordsBar(b => {
  pwBar = b; $("#password-bar").hidden = !b; if (!b) return;
  const fill = b.kind === "fill";
  $("#password-text").textContent = b.kind === "save" ? tr("Save password for {0}?", b.host) : b.kind === "update" ? tr("Update password for {0}?", b.host) : tr("Saved login for {0}", b.host);
  const pick = $("#password-user"); pick.hidden = !fill || b.users.length < 2; pick.replaceChildren(...(fill ? b.users : []).map(u => el("option", { value: u.id, textContent: u.username || tr("(no username)") })));
  $("#password-yes").textContent = fill ? tr("Fill saved login ({0})", b.users.length) : b.kind === "save" ? tr("Save") : tr("Update");
  $("#password-no").hidden = $("#password-never").hidden = fill; $("#password-no").textContent = tr("Not now"); $("#password-never").textContent = tr("Never for this site");
});
const pwAnswer = what => nav.passwordsBar(what, $("#password-user").value).then(r => { if (!r.ok) showNotice(tr("Passwords"), r.error); });
$("#password-yes").onclick = () => pwAnswer(pwBar?.kind === "fill" ? "fill" : "save");
$("#password-no").onclick = () => pwAnswer("later");
$("#password-never").onclick = () => pwAnswer("never");

async function openPasswords(query = "") {
  const r = await nav.passwordsList(query); if (!r.ok) { showNotice(tr("Passwords"), r.error); return; }
  reviewType = "passwords";
  const again = () => openPasswords($("#pw-search")?.value || "");
  const run = (p, done) => p.then(x => { if (!x.ok) showNotice(tr("Passwords"), x.error); else done?.(x); });
  const btn = (label, fn) => el("button", { className: "rev-button", textContent: label, onclick: fn });
  const sure = (label, sureLabel, fn) => { const b = btn(label, () => { if (b.dataset.sure) fn(); else { b.dataset.sure = "1"; b.textContent = sureLabel; } }); return b; };   // two clicks: nothing happens by accident
  const edit = (row, x) => run(nav.passwordsReveal(x.id), s => {
    const f = { username: el("input", { value: s.secret.username, placeholder: tr("Username"), autocomplete: "off" }), password: el("input", { type: "password", placeholder: tr("New password (empty keeps the current one)"), autocomplete: "new-password" }), note: el("input", { value: s.secret.note, placeholder: tr("Note"), autocomplete: "off" }) };
    row.replaceChildren(el("div", { className: "pw-edit" }, el("b", { textContent: x.origin }), f.username, f.password, f.note, el("div", {}, btn(tr("Save"), () => run(nav.passwordsUpdate(x.id, { username: f.username.value, password: f.password.value, note: f.note.value }), again)), btn(tr("Cancel"), again))));
  });
  const reveal = (row, x) => run(nav.passwordsReveal(x.id), s => { row.querySelector(".pw-site").append(el("div", { className: "pw-secret", textContent: s.secret.password })); row.querySelector("[data-role=show]").remove(); setTimeout(again, 15000); });
  const rows = r.entries.map(x => { const row = el("div", { className: "pw-row" }, el("div", { className: "pw-site" }, el("b", { textContent: x.origin.replace(/^https?:\/\//, "") }), el("div", { className: "rev-note", textContent: x.username || tr("(no username)") })));
    row.append(sure(tr("Show"), tr("Click again to show"), () => reveal(row, x)), btn(tr("Copy"), () => run(nav.passwordsCopy(x.id), () => showNotice(tr("Passwords"), tr("copied; the clipboard is cleared in 30 seconds")))), btn(tr("Edit"), () => edit(row, x)), sure(tr("Delete"), tr("Click again to delete"), () => run(nav.passwordsRemove(x.id), again)));
    row.querySelector("button").dataset.role = "show"; return row; });
  const search = el("input", { id: "pw-search", type: "search", placeholder: tr("Search"), value: query, autocomplete: "off", oninput: () => again() });
  const on = el("input", { type: "checkbox", id: "pw-on" }); on.checked = r.enabled; on.onchange = () => nav.settingSet("password_manager", on.checked).then(x => { if (!x.ok) showNotice(tr("Settings"), x.error); });
  const csvNote = el("div", { className: "rev-note" });
  const exp = sure(tr("Export to CSV…"), tr("The file is PLAIN TEXT: anyone who gets it sees every password. Click again to export"), () => run(nav.passwordsExport(), x => { csvNote.textContent = x.count ? tr("{0} logins exported. Delete the file when you no longer need it.", x.count) : ""; }));
  const imp = btn(tr("Import from CSV…"), () => { csvNote.replaceChildren(); run(nav.passwordsImportPick(), x => { if (!x.preview) return; const p = x.preview;
    csvNote.replaceChildren(el("div", { textContent: tr("{0} new, {1} already saved (skipped), {2} invalid (skipped)", p.fresh, p.duplicates, p.invalid) }), btn(tr("Cancel"), () => run(nav.passwordsImportCancel(p.id), () => csvNote.replaceChildren())), p.fresh ? btn(tr("Import {0}", p.fresh), () => run(nav.passwordsImportApply(p.id), y => { showNotice(tr("Passwords"), tr("{0} logins imported", y.added)); again(); })) : null); }); });
  openOverlay(tr("Passwords"), [
    !r.available ? el("div", { className: "rev-block rev-alert" }, el("b", { textContent: tr("No system keychain") }), el("div", { className: "rev-note", textContent: tr("Passwords cannot be saved on this computer: they are only ever stored encrypted with the system keychain, never as plain text.") })) : null,
    el("label", { className: "set-row set-switch" }, el("span", { className: "set-label" }, el("b", { textContent: tr("Offer to save and fill passwords") }), el("span", { className: "rev-note", textContent: tr("Stored encrypted on this computer only. The AI agent cannot read them.") })), on),
    search, ...(rows.length ? rows : [el("div", { className: "rev-note", textContent: query ? tr("no match") : tr("No saved passwords yet") })]),
    el("section", { className: "set-group" }, el("h3", { textContent: tr("Never save for these sites") }), ...(r.never.length ? r.never.map(o => el("div", { className: "pw-row" }, el("span", { className: "pw-site", textContent: o.replace(/^https?:\/\//, "") }), btn(tr("Remove"), () => run(nav.passwordsNeverRemove(o), again)))) : [el("div", { className: "rev-note", textContent: tr("none") })])),
    el("section", { className: "set-group" }, el("h3", { textContent: tr("Import and export") }), el("div", {}, imp, exp), csvNote)], null, tr("Close"));
  if (query) $("#pw-search").focus();
}
nav.ready().then(r => {
  bookmarkSidebarAvailable = r.bookmarkSidebarAvailable === true;
  if (!bookmarkSidebarAvailable) for (const button of bookmarkButtons) {
    button.removeAttribute("aria-controls"); button.removeAttribute("aria-expanded");
  }
  if (r.platform === "darwin") document.body.classList.add("mac"); else if (r.platform === "win32") document.body.classList.add("windows"); if (r.customTitle) document.body.classList.add("custom-title"); applyConfig(r); if (r.ui?.sidebarWidth) setSidebarWidth(r.ui.sidebarWidth); if (r.ui?.sidebarCollapsed) setSidebar(true);
  else if (r.settings?.tab_layout === "arc") setBookmarkPanel(true, false);
});
