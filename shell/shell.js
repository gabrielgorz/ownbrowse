// Interface do navegador. Fala com o processo principal so por `window.nav` (preload.js). Sem innerHTML: so DOM.
const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes("-") ? e.setAttribute(k, v) : (e[k] = v);   // data-* e aria-* sao ATRIBUTOS; o resto, propriedades
  e.append(...filhos.filter(Boolean)); return e;
};
const SVG = "http://www.w3.org/2000/svg";
const ICONES = { voltar: "M15 5l-7 7 7 7", avancar: "M9 5l7 7-7 7", recarregar: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5", mais: "M12 5v14M5 12h14", fechar: "M6 6l12 12M18 6L6 18",
  fixar: "M12 17v5M8 3h8l-1 6 3 4H6l3-4z", cadeado: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z", busca: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3", espaco: "M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4", relogio: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z", baixar: "M12 4v12M7 11l5 5 5-5M5 20h14", cima: "M6 15l6-6 6 6", baixo: "M6 9l6 6 6-6", estrela: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" };
const icone = nome => { const s = document.createElementNS(SVG, "svg"); s.setAttribute("viewBox", "0 0 24 24"); const p = document.createElementNS(SVG, "path"); p.setAttribute("d", ICONES[nome]); s.append(p); return s; };
let E = { abas: [], ativa: null, espaco: null, espacos: [] };   // ultimo estado vindo do processo principal

const dominio = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
function favicon(a) {   // icone do site; sem ele, uma bolinha com a inicial
  if ((a.favicon || "").startsWith("data:image/")) { const i = el("img", { className: "favicon", src: a.favicon, alt: "" }); i.onerror = () => i.replaceWith(inicial(a)); return i; }
  return inicial(a);
}
const inicial = a => el("span", { className: "favicon", textContent: (dominio(a.url) || a.titulo || "?")[0].toUpperCase() });

let arrastando = null, adiado = null;   // id da aba sendo arrastada; estado que chegou durante o arrasto (refazer o DOM cancelaria o arrasto)
const limpaArrasto = () => { arrastando = null; document.body.classList.remove("arrastando"); document.querySelectorAll(".alvo-soltar").forEach(x => x.classList.remove("alvo-soltar")); if (adiado) { const e = adiado; adiado = null; desenha(e); } };
function arrastavel(elem, a, fixa) {
  elem.draggable = true;
  elem.addEventListener("dragstart", ev => { arrastando = a.id; document.body.classList.add("arrastando"); ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", String(a.id)); });
  elem.addEventListener("dragend", limpaArrasto);
  elem.addEventListener("dragover", ev => { if (arrastando === null || arrastando === a.id) return; ev.preventDefault(); ev.stopPropagation(); elem.classList.add("alvo-soltar"); });
  elem.addEventListener("dragleave", () => elem.classList.remove("alvo-soltar"));
  elem.addEventListener("drop", ev => { ev.preventDefault(); ev.stopPropagation(); const id = arrastando; limpaArrasto(); if (id !== null && id !== a.id) nav.moverAba(id, a.id, fixa); });   // soltar sobre uma aba: vai para antes dela, e no grupo dela
}
for (const [sel, fixa] of [["#favoritos", true], ["#abas", false]]) {   // soltar na area vazia: vai para o fim do grupo
  $(sel).addEventListener("dragover", ev => { if (arrastando !== null) ev.preventDefault(); });
  $(sel).addEventListener("drop", ev => { ev.preventDefault(); const id = arrastando; limpaArrasto(); if (id !== null) nav.moverAba(id, null, fixa); });
}
function desenha(e) {
  E = e;
  if (arrastando !== null) { adiado = e; return; }
  if (abaDaBusca !== null && abaDaBusca !== e.ativa && !$("#busca-pagina").hidden) fechaBusca();
  abaDaBusca = e.ativa;
  const esp = e.espacos.find(x => x.id === e.espaco) || e.espacos[0];
  if (esp) document.documentElement.style.setProperty("--cor-espaco", esp.cor);
  const doEspaco = e.abas.filter(a => a.espaco === e.espaco);
  const ativaAba = e.abas.find(a => a.id === e.ativa);

  // endereco atual (o "pill"): so o dominio, como no Arc; clicar abre a barra de comandos
  for (const id of ["#pill", "#pill2"]) {
    const t = ativaAba && ativaAba.url !== "about:blank" ? dominio(ativaAba.url) || ativaAba.url : "Pesquise ou digite um endereço";
    $(id).replaceChildren(icone(ativaAba?.url.startsWith("https:") ? "cadeado" : "busca"), el("span", { className: "pill-texto" + (ativaAba && ativaAba.url !== "about:blank" ? "" : " vazio"), textContent: t }));
    $(id).title = ativaAba?.url || "";
  }
  for (const id of ["#estrela", "#estrela2"]) { $(id).replaceChildren(icone("estrela")); $(id).classList.toggle("marcado", !!ativaAba?.marcado); $(id).title = ativaAba?.marcado ? "Remover dos marcadores" : "Marcar esta página"; }
  // favoritos = abas fixas do espaco
  const comArrasto = (elem, a, fixa) => { arrastavel(elem, a, fixa); return elem; };
  $("#favoritos").replaceChildren(...doEspaco.filter(a => a.fixa).map(a => comArrasto(el("button", { "data-id": a.id, className: "fav" + (a.id === e.ativa ? " ativa" : "") + (a.dormindo ? " dormindo" : ""), title: a.titulo || a.url,
    onclick: () => nav.ativarAba(a.id), oncontextmenu: ev => { ev.preventDefault(); nav.fixar(a.id); } }, favicon(a), a.carregando && el("span", { className: "gira" })), a, true)));
  // abas soltas do espaco
  const linhas = doEspaco.filter(a => !a.fixa).map(a => comArrasto(el("div", { "data-id": a.id, className: "aba" + (a.id === e.ativa ? " ativa" : "") + (e.divisao && e.divisao.includes(a.id) && a.id !== e.ativa ? " lado" : "") + (a.dormindo ? " dormindo" : ""), title: (a.dormindo ? "Dormindo (sem memória usada) · " : "") + a.url, onclick: () => nav.ativarAba(a.id) },
    a.carregando ? el("span", { className: "gira" }) : favicon(a),
    el("span", { className: "titulo", textContent: a.titulo || a.url }),
    el("span", { className: "acoes" },
      el("button", { title: "Fixar aba", "aria-label": "Fixar aba", onclick: ev => { ev.stopPropagation(); nav.fixar(a.id); } }, icone("fixar")),
      el("button", { title: "Fechar aba", "aria-label": "Fechar aba", onclick: ev => { ev.stopPropagation(); nav.fecharAba(a.id); } }, icone("fechar")))), a, false));
  $("#abas").replaceChildren(el("button", { className: "nova-aba-linha", onclick: () => abrePaleta("nova") }, icone("mais"), "Nova aba"), ...linhas);
  // rodape: espacos
  $("#rodape").replaceChildren(...e.espacos.map(x => el("button", { className: "espaco-ponto" + (x.id === e.espaco ? " ativo" : ""), title: x.nome, style: `--c:${x.cor}`, onclick: () => nav.ativarEspaco(x.id) }, el("span"))),
    el("button", { className: "icone", title: "Novo espaço", "aria-label": "Novo espaço", onclick: () => abrePaleta("nova", "Espaço ") }, icone("mais")),
    el("button", { id: "btn-downloads", className: "icone" + (D.some(d => d.estado === "baixando") ? " ativo" : ""), title: "Downloads", "aria-label": "Downloads", style: D.length ? "" : "display:none", onclick: () => { $("#painel-downloads").hidden = !$("#painel-downloads").hidden; } }, icone("baixar")),
    esp && el("span", { className: "rodape-nome", textContent: esp.nome }));
  if (!$("#paleta").hidden) desenhaLista();
}
// ---------------------------------------------------------------- pedido de permissao de um site (camera, localizacao...). Fica na lateral: a pagina nao o cobre.
let pedidoId = null;
nav.aoPedirPermissao(p => { pedidoId = p ? p.id : null; $("#permissao").hidden = !p; if (p) { $("#permissao-texto").textContent = p.texto; $("#permissao-lembrar").checked = true; } });
$("#permissao-ok").onclick = () => nav.responderPermissao(pedidoId, true, $("#permissao-lembrar").checked);
$("#permissao-nao").onclick = () => nav.responderPermissao(pedidoId, false, $("#permissao-lembrar").checked);

// ---------------------------------------------------------------- busca na pagina (a barra fica na lateral: a pagina continua visivel)
const abreBusca = () => { $("#busca-pagina").hidden = false; $("#busca-q").focus(); $("#busca-q").select(); if ($("#busca-q").value) nav.buscarNaPagina($("#busca-q").value, "nova"); };
const fechaBusca = () => { $("#busca-pagina").hidden = true; $("#busca-n").textContent = ""; nav.buscarNaPaginaFim(); };
$("#busca-q").addEventListener("input", () => { if (!$("#busca-q").value) $("#busca-n").textContent = ""; nav.buscarNaPagina($("#busca-q").value, "nova"); });
$("#busca-q").addEventListener("keydown", ev => {
  if (ev.key === "Escape") { ev.preventDefault(); fechaBusca(); }
  else if (ev.key === "Enter") { ev.preventDefault(); nav.buscarNaPagina($("#busca-q").value, ev.shiftKey ? "tras" : "frente"); }
});
$("#busca-ant").onclick = () => nav.buscarNaPagina($("#busca-q").value, "tras");
$("#busca-prox").onclick = () => nav.buscarNaPagina($("#busca-q").value, "frente");
$("#busca-fechar").onclick = fechaBusca;
$("#busca-ant").replaceChildren(icone("cima")); $("#busca-prox").replaceChildren(icone("baixo")); $("#busca-fechar").replaceChildren(icone("fechar"));
nav.aoAbrirBusca(abreBusca);
nav.aoResultadoBusca(r => { $("#busca-n").textContent = r.total ? `${r.ativo}/${r.total}` : ($("#busca-q").value ? "0" : ""); });
let abaDaBusca = null;   // trocar de aba fecha a busca (a pesquisa era da outra pagina)

// ---------------------------------------------------------------- downloads
let D = [];
const mb = b => b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB";
function desenhaDownloads(lista) {
  D = lista;
  $("#painel-downloads").replaceChildren(...D.map(d => el("div", { className: "download " + d.estado, title: d.estado === "concluido" ? "Mostrar na pasta" : d.nome,
    onclick: () => d.estado === "concluido" ? nav.mostrarDownload(d.id) : d.estado === "baixando" && nav.cancelarDownload(d.id) },
    el("div", { className: "download-nome", textContent: d.nome }),
    el("div", { className: "download-info", textContent: d.estado === "baixando" ? `${mb(d.recebido)}${d.total ? " de " + mb(d.total) : ""} · clique para cancelar` : d.estado === "concluido" ? `${mb(d.recebido)} · clique para mostrar na pasta` : d.estado === "cancelado" ? "cancelado" : "falhou" }),
    d.estado === "baixando" && d.total ? el("div", { className: "barra" }, el("div", { style: `width:${Math.round(100 * d.recebido / d.total)}%` })) : null)));
  desenha(E);   // atualiza o botao do rodape
}
function aplicaConfig({ ajustes, css, erros }) {
  if (ajustes) document.body.dataset.abas = ajustes.abas;
  $("#estilo-usuario").textContent = css || "";
  const x = $("#erro"); x.hidden = !(erros && erros.length); x.textContent = (erros || []).join("\n");
  medeArea();   // mudar layout muda onde a pagina da aba deve ser desenhada
}
// O processo principal desenha a pagina por cima de #conteudo: diga a ele onde esse retangulo esta.
// (DOMRect nao atravessa a ponte segura: perde os campos. Por isso vai um objeto simples.)
// (Sem requestAnimationFrame: ele fica parado com a janela coberta, e getBoundingClientRect ja forca o layout.)
function medeArea() { const r = $("#conteudo").getBoundingClientRect(); nav.area({ x: r.x, y: r.y, width: r.width, height: r.height }); }

// ---------------------------------------------------------------- barra de comandos
let modo = "nova", sel = 0, itens = [], sugestoes = [], favs = [], permSite = { host: "", n: 0 };   // sugestoes = historico que casa com o que foi digitado
let pedido = 0;
function buscaSugestoes() { { const q = $("#paleta-q").value.trim(), n = pedido + 1; nav.marcadores(q).then(r => { if (n >= pedido && !$("#paleta").hidden) { favs = r; desenhaLista(); } }); } nav.permissoesSite().then(r => { permSite = r; if (!$("#paleta").hidden) desenhaLista(); }); const q = $("#paleta-q").value.trim(), n = ++pedido; nav.historico(q).then(r => { if (n === pedido && !$("#paleta").hidden) { sugestoes = r; desenhaLista(); } }); }
function abrePaleta(m, prefixo = "") {
  modo = m;
  const a = E.abas.find(x => x.id === E.ativa);
  $("#paleta").hidden = false;
  nav.paleta(true);   // esconde a pagina (a view nativa cobriria esta tela)
  $("#paleta-q").placeholder = m === "dividir" ? "Escolha a outra página ou digite um endereço" : "Pesquise, digite um endereço ou um comando";
  $("#paleta-q").value = prefixo || (m === "atual" && a && a.url !== "about:blank" ? a.url : "");
  sel = 0; sugestoes = []; desenhaLista(); buscaSugestoes();
  $("#paleta-q").focus(); $("#paleta-q").select();
}
function fechaPaleta() { $("#paleta").hidden = true; nav.paleta(false); }
function calculaItens() {
  const q = $("#paleta-q").value.trim(), ql = q.toLowerCase(), r = [];
  const ativaAba = E.abas.find(x => x.id === E.ativa);
  const espNome = (E.espacos.find(x => x.id === E.espaco) || {}).nome;
  if (modo === "dividir") {   // escolher a segunda pagina da divisao de tela
    if (q) r.push({ rot: `Abrir «${q}» ao lado`, dica: "Enter", f: () => nav.abrir(q, "dividir") });
    for (const a of E.abas.filter(x => x.id !== E.ativa && x.espaco === E.espaco && (!q || `${x.titulo} ${x.url}`.toLowerCase().includes(ql))).slice(0, 8)) r.push({ rot: `Dividir com ${a.titulo || a.url}`, dica: "aba", ab: a, f: () => nav.dividir(a.id) });
    return r;
  }
  const ehNovoEspaco = /^espa[cç]o\s/i.test(q);
  if (ehNovoEspaco) r.push({ rot: `Criar espaço «${q.replace(/^espa[cç]o\s+/i, "")}»`, dica: "Enter", f: () => nav.criarEspaco(q.replace(/^espa[cç]o\s+/i, "")) });
  else if (q) r.push({ rot: `${modo === "atual" ? "Ir para" : "Abrir"} «${q}»`, dica: "Enter", f: () => nav.abrir(q, modo) });
  const abas = E.abas.filter(a => a.id !== E.ativa && (!q || `${a.titulo} ${a.url}`.toLowerCase().includes(ql)));
  for (const a of abas.slice(0, 6)) r.push({ rot: a.titulo || a.url, dica: (E.espacos.find(x => x.id === a.espaco)?.nome === espNome ? "" : (E.espacos.find(x => x.id === a.espaco) || {}).nome) || "aba", ab: a, f: () => nav.ativarAba(a.id) });
  const abertas = new Set(E.abas.map(a => a.url));
  for (const m of favs.filter(m => !abertas.has(m.url)).slice(0, 4)) r.push({ rot: m.titulo || m.url, dica: "marcador · " + dominio(m.url), fav: true, f: () => nav.abrir(m.url, modo) });
  const nosFavs = new Set(favs.map(m => m.url));
  for (const h of sugestoes.filter(h => !abertas.has(h.url) && !nosFavs.has(h.url)).slice(0, 5)) r.push({ rot: h.titulo || h.url, dica: dominio(h.url), hist: true, f: () => nav.abrir(h.url, modo) });
  const acoes = [
    { rot: "Nova aba", f: () => nav.novaAba() },
    { rot: ativaAba?.marcado ? "Remover esta página dos marcadores" : "Marcar esta página", f: () => nav.marcarPagina() },
    { rot: "Limpar o histórico", f: () => nav.limparHistorico() },
    ...(permSite.n ? [{ rot: `Revogar as permissões de ${permSite.host}`, f: () => nav.revogarPermissoes() }] : []),
    { rot: "Dividir a tela…", f: () => abrePaleta("dividir") },
    ...(E.divisao ? [{ rot: "Sair da divisão de tela", f: () => nav.sairDivisao() }] : []),
    { rot: ativaAba?.fixa ? "Desafixar esta aba" : "Fixar esta aba", f: () => ativaAba && nav.fixar(ativaAba.id) },
    { rot: "Fechar esta aba", f: () => ativaAba && nav.fecharAba(ativaAba.id) },
    { rot: "Recarregar", f: () => nav.acao("recarregar") },
    { rot: "Inspecionar a interface do navegador", f: () => nav.acao("inspecionar-interface") },
  ];
  for (const x of acoes) if (q && x.rot.toLowerCase().includes(ql)) r.push({ ...x, dica: "comando" });
  if (!q) for (const x of acoes.slice(0, 3)) r.push({ ...x, dica: "comando" });
  return r;
}
function desenhaLista() {
  itens = calculaItens();
  sel = Math.min(sel, Math.max(0, itens.length - 1));
  $("#paleta-lista").replaceChildren(...itens.map((it, i) => el("li", { className: i === sel ? "sel" : "", onmousemove: () => { if (sel !== i) { sel = i; desenhaLista(); } }, onclick: () => executa(i) },
    it.ab ? favicon(it.ab) : icone(it.rot.startsWith("Criar espaço") ? "espaco" : it.fav ? "estrela" : it.hist ? "relogio" : it.dica === "comando" ? "mais" : "busca"),
    el("span", { className: "rotulo", textContent: it.rot }), el("span", { className: "dica", textContent: it.dica || "" }))));
}
function executa(i) { const it = itens[i]; if (!it) return; fechaPaleta(); it.f(); }
$("#paleta-q").addEventListener("input", () => { sel = 0; desenhaLista(); buscaSugestoes(); });
$("#paleta-q").addEventListener("keydown", ev => {
  if (ev.key === "Escape") { ev.preventDefault(); fechaPaleta(); }
  else if (ev.key === "ArrowDown") { ev.preventDefault(); sel = (sel + 1) % Math.max(1, itens.length); desenhaLista(); }
  else if (ev.key === "ArrowUp") { ev.preventDefault(); sel = (sel - 1 + itens.length) % Math.max(1, itens.length); desenhaLista(); }
  else if (ev.key === "Enter") { ev.preventDefault(); executa(sel); }
});
$("#paleta").addEventListener("mousedown", ev => { if (ev.target === $("#paleta")) fechaPaleta(); });   // clicar fora fecha

// ---------------------------------------------------------------- ligacoes
for (const [id, nome] of [["#voltar", "voltar"], ["#avancar", "avancar"], ["#recarregar", "recarregar"], ["#voltar2", "voltar"], ["#avancar2", "avancar"], ["#recarregar2", "recarregar"]]) {
  $(id).replaceChildren(icone(nome)); $(id).onclick = () => nav.acao(nome);
}
$("#pill").onclick = $("#pill2").onclick = () => abrePaleta("atual");
$("#estrela").onclick = $("#estrela2").onclick = () => nav.marcarPagina();
new ResizeObserver(medeArea).observe($("#conteudo"));
nav.aoMudarAbas(desenha);
nav.aoMudarConfig(aplicaConfig);
nav.aoMudarDownloads(desenhaDownloads);
nav.aoAbrirPaleta(m => abrePaleta(m));
nav.pronto().then(r => { if (r.plataforma === "darwin") document.body.classList.add("mac"); if (r.tituloProprio) document.body.classList.add("titulo-proprio"); aplicaConfig(r); });
