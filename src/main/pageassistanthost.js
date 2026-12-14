const { setTimeout: delay } = require("node:timers/promises");
const { findAgent, labelOf } = require("./agentdiscovery.js");
const { pageCommand, PageAgentCompatibilityError, runPageAgent } = require("./pageagent.js");
const { webUrl, readingLink, modelDecision, pageSnapshot, publicSnapshot } = require("./pageassistant.js");
const { tr } = require("./i18n.js");

const MAX_HOPS = 2;
const approvalCommands = ({ agent, cmd, args, checkArgs }) => agent === "copilot"
  ? [[agent, cmd]] : [[cmd, "--version"], ...(agent === "claude" ? [[cmd, ...checkArgs]] : []), [cmd, ...args]];
const SNAPSHOT = [{ code: `(${pageSnapshot})()` }];

const redactUrls = text => text.replace(/(?:https?:)?\/\/[^\s<>]+|\/[a-z0-9_./%-]+[?#][^\s<>]+/gi, value => {
  if (!/^https?:/i.test(value)) return value.split(/[?#]/, 1)[0];
  const url = webUrl(value);
  return url ? url.origin + url.pathname : "[URL]";
});

class PublicPageError extends Error {}

// Node fetch has no Chromium cookie jar, client certificates or browser authentication.
async function fetchPublicPage(destination, origin, signal) {
  let url = destination;
  for (let redirects = 0; redirects <= 2; redirects++) {
    if (!readingLink(url, origin)) throw new PublicPageError(tr("A redirect left the allowed reading pages."));
    const response = await fetch(url, { credentials: "omit", redirect: "manual", signal, headers: { Accept: "text/html" } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location || redirects === 2) throw new PublicPageError(tr("A redirect left the allowed reading pages."));
      url = new URL(location, url).href;
      continue;
    }
    if (response.headers.has("content-disposition")) {
      await response.body?.cancel();
      throw new PublicPageError(tr("The assistant blocked a download."));
    }
    if (!response.ok || !/^text\/html(?:;|$)/i.test(response.headers.get("content-type") || "")) {
      await response.body?.cancel();
      throw new PublicPageError(tr("The link did not return a public HTML page."));
    }
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let bytes = 0, html = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return { url, html: html + decoder.decode() };
        bytes += value.length;
        if (bytes > 512 * 1024) throw new PublicPageError(tr("The public page is too large to read."));
        html += decoder.decode(value, { stream: true });
      }
    } finally { await reader.cancel().catch(() => {}); }
  }
}

module.exports = function createPageAssistant({ preferred, approve, current, send, test = false }) {
  const documents = new WeakMap();
  let run, fixture, approvedCommand;
  function selected() {
    const found = test ? fixture?.found : findAgent(preferred(), false);
    const command = pageCommand(found, test ? "darwin" : process.platform);
    return { agent: found ? labelOf(found.agent) : null, command };
  }
  function status() {
    const { agent, command } = selected();
    return { agent, compatible: !!command };
  }
  function stop(message = "") {
    const old = run;
    if (!old) return;
    run = undefined;
    old.controller.abort();
    send({ tab: old.tab, phase: "idle", text: message, trail: message ? old.trail : [] });
  }
  const documentOf = wc => documents.get(wc);
  function attach(wc) {
    documents.set(wc, 0);
    wc.on("did-start-navigation", ({ isMainFrame }) => {
      if (!isMainFrame) return;
      documents.set(wc, documentOf(wc) + 1);
      if (run?.wc === wc) stop();
    });
    wc.on("render-process-gone", () => { if (run?.wc === wc) stop(); });
    wc.once("destroyed", () => { if (run?.wc === wc) stop(); });
  }
  function activeChanged() {
    if (run && current()?.wc !== run.wc) stop();
  }
  async function snapshot(r) {
    const url = r.wc.getURL(), document = documentOf(r.wc);
    const data = await r.wc.executeJavaScriptInIsolatedWorld(1001, SNAPSHOT);
    if (run !== r || current()?.wc !== r.wc || documentOf(r.wc) !== document || r.wc.getURL() !== url || data?.url !== url) throw new Error("Document changed");
    return data;
  }
  async function work(r, command, question, mode) {
    const { signal } = r.controller;
    const timeout = setTimeout(() => { if (run === r) stop(tr("The page assistant timed out.")); }, 60000);
    const report = (phase, text) => send({ tab: r.tab, phase, text, trail: [...r.trail], suggestion: phase === "idle" ? r.suggestion : undefined });
    try {
      const seen = new Set();
      let data = await snapshot(r);
      for (let hops = 0; ; hops++) {
        if (!data.text && !data.selection) { report("idle", tr("No visible page text was found.")); return; }
        const page = webUrl(data.url);
        if (!page || page.origin !== r.origin) throw new Error("Origin changed");
        seen.add(page.href);
        const links = mode === "navigate" && hops < MAX_HOPS ? data.links.flatMap(({ url, label }, i) => {
          const target = webUrl(url);
          if (!target || seen.has(target.href)) return [];
          if (target.origin === r.origin && !readingLink(target.href, r.origin, label)) return [];
          return [{ id: i + 1, label, target }];
        }) : [];
        const input = { question, mode, text: redactUrls(data.text), selection: redactUrls(data.selection),
          links: links.map(({ id, label, target }) => ({ id, label: redactUrls(label), external: target.origin !== r.origin })) };
        const answer = modelDecision(await (test ? fixture.answer(input, signal) : runPageAgent(command, input, signal, process.env)));
        if (run !== r || current()?.wc !== r.wc) return;
        if (!answer) throw new Error("Invalid model decision");
        if (!answer.linkId) { report("idle", answer.answer); return; }
        const link = links.find(link => link.id === answer.linkId);
        if (!link) { report("idle", tr("The assistant can only follow visible reading links from this page.")); return; }
        if (link.target.origin !== r.origin) { report("idle", tr("External link: {0} ({1}). Open it yourself from the page.", link.label, link.target.hostname)); return; }
        report("busy", tr("Opening {0}", link.target.href));
        await delay(500, undefined, { signal });
        const fresh = hops ? data : await snapshot(r);
        if (!fresh.links.some(({ url, label }) => url === link.target.href && readingLink(url, r.origin, label))) {
          report("idle", tr("The suggested link changed before it could be opened.")); return;
        }
        const fetched = await fetchPublicPage(link.target.href, r.origin, signal);
        if (run !== r || current()?.wc !== r.wc) return;
        if (seen.has(fetched.url)) { report("idle", tr("The reading link led to a page already visited.")); return; }
        data = await r.wc.executeJavaScriptInIsolatedWorld(1001, [{
          code: `(${publicSnapshot})(${JSON.stringify(fetched.html)}, ${JSON.stringify(fetched.url)})`
        }]);
        if (run !== r || current()?.wc !== r.wc) return;
        r.suggestion = fetched.url;
        r.trail.push(fetched.url);
        report("busy", tr("Reading the page…"));
      }
    } catch (error) {
      if (run === r) report("idle", error instanceof PublicPageError ? error.message : error instanceof PageAgentCompatibilityError
        ? tr("The selected CLI could not start in text-only mode. Check its version and existing sign-in.")
        : tr("The page assistant could not complete the request."));
    } finally {
      clearTimeout(timeout);
      r.busy = false;
    }
  }
  async function start(mode, question, tab, url, document) {
    if (!["ask", "navigate"].includes(mode) || typeof question !== "string" || question.length > 2000 || !question.trim()) return "invalid";
    const ctx = current(), page = webUrl(url);
    if (!ctx || ctx.tab !== tab || documentOf(ctx.wc) !== document || !page || ctx.wc.getURL() !== url || ctx.wc.isLoadingMainFrame()) return "unavailable";
    if (run?.busy) return "busy";
    const { agent, command } = selected();
    if (!command) return "incompatible";
    const r = run = { ...ctx, controller: new AbortController(), busy: true, origin: page.origin, trail: [page.origin + page.pathname] };
    const identity = JSON.stringify(approvalCommands(command));
    try {
      if (approvedCommand !== identity) {
        const accepted = await approve(agent, approvalCommands(command), command.agent);
        if (run !== r || current()?.wc !== ctx.wc || documentOf(ctx.wc) !== document) return "unavailable";
        if (!accepted) return "declined";
        const latest = selected().command;
        if (!latest || JSON.stringify(approvalCommands(latest)) !== identity) return "incompatible";
        approvedCommand = identity; // Process-local, separate from the sealed customization approval.
      }
    } catch {
      return "unavailable";
    } finally {
      if (run === r) r.busy = false;
    }
    r.busy = true;
    send({ tab, phase: "busy", text: tr("Reading the page…"), trail: [...r.trail] });
    void work(r, command, question.trim(), mode);
    return "started";
  }
  function suggested(tab, url) {
    return !!run && !run.busy && run.tab === tab && current()?.wc === run.wc &&
      run.suggestion === url && readingLink(url, run.origin);
  }
  return { attach, stop, start, activeChanged, documentOf, status, suggested,
    setFixture: value => { if (test) { fixture = value; approvedCommand = undefined; } } };
};
