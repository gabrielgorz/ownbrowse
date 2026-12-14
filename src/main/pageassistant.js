// Only ordinary, credential-free reading routes may be followed automatically.
function webUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

const READING = /\/(?:docs?|documentation|help|support|guides?|manual|reference|learn|articles?|faq|wiki|ajuda|documentacao|guias?|artigos?)(?:\/|$)/i;
const ACTION = /\b(?:delete|remove|add|cancel|create|save|deploy|publish|transfer|destroy|erase|reset|logout|sign[ -]?out|sign[ -]?in|login|unsubscribe|subscribe|download|export|import|upload|checkout|buy|pay|purchase|confirm|approve|submit|edit|update|install|run|execute|token|signed|admin|api|excluir|apagar|remover|sair|baixar|cancelar|comprar|confirmar|editar)\b/iu;
function readingLink(value, origin, label = "") {
  const url = webUrl(value);
  return url?.origin === origin && !/[?#]/.test(value) &&
    /^\/(?:[a-z0-9_-]{1,80}\/)*[a-z0-9_-]{0,80}(?:\.html?)?$/i.test(url.pathname) &&
    READING.test(url.pathname) && !ACTION.test((url.pathname + " " + label).replaceAll("_", " "));
}

function modelDecision(value) {
  if (!value || Object.keys(value).length !== 2 || typeof value.answer !== "string" ||
    !Number.isInteger(value.linkId) || value.linkId < 0 || value.linkId > 24 || value.answer.length > 6000) return null;
  return (!!value.answer.trim() === (value.linkId > 0)) ? null : value;
}

// Runs in a dedicated isolated world. Only bounded, rendered top-document text and anchor labels are collected.
function pageSnapshot() {
  if (!document.body) return null;
  const excluded = "form,input,textarea,select,option,button,datalist,[form],[contenteditable],[role='form'],[role='textbox'],[role='combobox'],script,style,noscript,template,svg,iframe,canvas,[hidden],[inert],[aria-hidden='true']";
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      return node.matches(excluded) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    }
  });
  if (document.body.matches(excluded)) return null;
  // Hit testing skips pointer-transparent overlays. Treat their rectangles as occluded.
  const elements = document.querySelectorAll("body, body *");
  if (elements.length > 12000) return { url: location.href, text: "", selection: "", links: [] };
  const overlays = [];
  for (const element of elements) {
    if (getComputedStyle(element).pointerEvents !== "none" ||
        !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    for (const rect of element.getClientRects()) {
      if (rect.width && rect.height && rect.right > 0 && rect.bottom > 0 && rect.left < innerWidth && rect.top < innerHeight) overlays.push(rect);
      if (overlays.length > 128) return { url: location.href, text: "", selection: "", links: [] };
    }
  }
  const selection = window.getSelection();
  const selected = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  const range = document.createRange();
  let text = "", selectionText = "", checked = 0, words = 0;
  const anchors = new Map();
  for (let node; checked++ < 5000 && words < 3200 && (node = walker.nextNode());) {
    if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
    const parent = node.parentElement;
    if (!parent.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) &&
        getComputedStyle(parent).display !== "contents") continue;
    const style = getComputedStyle(parent);
    if (style.color === "rgba(0, 0, 0, 0)" || style.webkitTextSecurity !== "none") continue;
    const anchor = parent.closest("a[href]");
    const canLink = anchor && !anchor.closest("form,[contenteditable]") &&
      !anchor.matches("[download],[ping],[onclick],[target]:not([target='_self']),[role]:not([role='link'])");
    const inSelection = selected?.intersectsNode(node);
    const from = selected?.startContainer === node ? selected.startOffset : 0;
    const to = selected?.endContainer === node ? selected.endOffset : node.length;
    for (const word of node.data.slice(0, 16000).matchAll(/\S+/g)) {
      if (++words > 3200) break;
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      const rects = [...range.getClientRects()];
      if (!rects.length || !rects.every(r => {
        if (r.width <= 0 || r.height <= 0 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return false;
        if (overlays.some(o => o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top)) return false;
        const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return hit === parent || (style.display === "contents" && hit === parent.parentElement);
      })) continue;
      const part = word[0].slice(0, 300);
      if (text.length < 10000) text += part + " ";
      if (inSelection && selectionText.length < 1500) {
        const start = Math.max(from, word.index), end = Math.min(to, word.index + word[0].length);
        if (end > start) selectionText += node.data.slice(start, Math.min(end, start + 300)) + " ";
      }
      if (canLink && (anchors.has(anchor) || anchors.size < 24)) {
        const label = anchors.get(anchor) || "";
        if (label.length < 120) anchors.set(anchor, (label + part + " ").slice(0, 120));
      }
    }
  }
  return {
    url: location.href, text: text.trim().slice(0, 10000), selection: selectionText.trim().slice(0, 1500),
    links: [...anchors].map(([anchor, label]) => ({ url: anchor.href.slice(0, 2049), label: label.trim() }))
  };
}

// The fetched document stays inside an inert template, so scripts, subresources and refresh never run.
function publicSnapshot(html, url) {
  const template = document.createElement("template");
  template.setHTMLUnsafe(html);
  const root = template.content;
  const excluded = "head,title,script,style,noscript,template,form,input,textarea,select,button,dialog,iframe,object,embed,svg,canvas,details:not([open]),[hidden],[inert],[style],[contenteditable],[aria-hidden='true'],[role='form'],[class~='hidden'],[class~='sr-only'],[class~='visually-hidden']";
  for (const element of root.querySelectorAll(excluded)) element.remove();
  const text = [], links = [];
  let size = 0;
  for (const element of root.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,dt,dd,pre,blockquote,td,th,a[href]")) {
    const label = element.textContent.trim().replace(/\s+/g, " ").slice(0, 2000);
    if (!label) continue;
    if (size < 10000) { text.push(label); size += label.length + 1; }
    if (links.length >= 24 || !element.matches("a[href]:not([download],[ping],[onclick],[target]:not([target='_self']))")) continue;
    try { links.push({ url: new URL(element.getAttribute("href"), url).href.slice(0, 2049), label: label.slice(0, 120) }); } catch { /* invalid link */ }
  }
  return { url, text: text.join(" ").slice(0, 10000), selection: "", links };
}

module.exports = { webUrl, readingLink, modelDecision, pageSnapshot, publicSnapshot };
