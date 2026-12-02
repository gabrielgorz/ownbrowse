// Interface do navegador. Fala com o processo principal so por `window.nav` (preload.js). Sem innerHTML: so DOM.
const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k.includes("-") ? e.setAttribute(k, v) : (e[k] = v);   // data-* e aria-* sao ATRIBUTOS; o resto, propriedades
  e.append(...filhos.filter(Boolean)); return e;
};
const SVG = "http://www.w3.org/2000/svg";
const ICONES = { voltar: "M15 5l-7 7 7 7", avancar: "M9 5l7 7-7 7", recarregar: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5", mais: "M12 5v14M5 12h14", fechar: "M6 6l12 12M18 6L6 18",
  fixar: "M12 17v5M8 3h8l-1 6 3 4H6l3-4z", cadeado: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z", busca: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3", espaco: "M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4", relogio: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z", baixar: "M12 4v12M7 11l5 5 5-5M5 20h14", cima: "M6 15l6-6 6 6", baixo: "M6 9l6 6 6-6", terminal: "M4 5h16v14H4zM7 9l3 3-3 3M12 15h5", engrenagem: "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM19.4 13a7.6 7.6 0 0 0 0-2l2-1.5-2-3.4-2.3.9a7.6 7.6 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.6 7.6 0 0 0-1.7 1l-2.3-.9-2 3.4 2 1.5a7.6 7.6 0 0 0 0 2l-2 1.5 2 3.4 2.3-.9a7.6 7.6 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.6 7.6 0 0 0 1.7-1l2.3.9 2-3.4z", faisca: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 17l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z", estrela: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" };
const icone = nome => { const s = document.createElementNS(SVG, "svg"); s.setAttribute("viewBox", "0 0 24 24"); const p = document.createElementNS(SVG, "path"); p.setAttribute("d", ICONES[nome]); s.append(p); return s; };
let E = { abas: [], ativa: null, espaco: null, espacos: [] };   // ultimo estado vindo do processo principal

const dominio = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
function favicon(a) {   // icone do site; sem ele, uma bolinha com a inicial
  if (a.tipo === "painel") return el("span", { className: "favicon icone-terminal" }, icone("espaco"));   // painel de plugin: icone proprio
  if (a.tipo === "terminal") return el("span", { className: "favicon icone-terminal" }, icone("terminal"));   // aba de terminal: icone proprio, nunca o que o programa pedir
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
    const ehTerm = ativaAba?.tipo === "terminal" || ativaAba?.tipo === "painel";
    const t = ativaAba?.tipo === "painel" ? `Painel · ${ativaAba.titulo}` : ehTerm ? `Terminal: ${ativaAba.titulo}` : ativaAba && ativaAba.url !== "about:blank" ? dominio(ativaAba.url) || ativaAba.url : "Pesquise ou digite um endereço";
    $(id).replaceChildren(icone(ehTerm ? "terminal" : ativaAba?.url.startsWith("https:") ? "cadeado" : "busca"), el("span", { className: "pill-texto" + (ehTerm || (ativaAba && ativaAba.url !== "about:blank") ? "" : " vazio"), textContent: t }));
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
    el("button", { className: "icone", title: "Novo espaço", "aria-label": "Novo espaço", onclick: () => abrePaleta("nova", "Espaço ") }, icone("espaco")),
    el("button", { id: "btn-downloads", className: "icone" + (D.some(d => d.estado === "baixando") ? " ativo" : ""), title: "Downloads", "aria-label": "Downloads", style: D.length ? "" : "display:none", onclick: () => { $("#painel-downloads").hidden = !$("#painel-downloads").hidden; } }, icone("baixar")),
    esp && el("span", { className: "rodape-nome", textContent: esp.nome }));
  if (!$("#paleta").hidden) desenhaLista();
}
// ---------------------------------------------------------------- plugins: aviso e revisao (a decisao e SEMPRE de uma pessoa, aqui)
let avisoTimer = null;
function mostraAviso(quem, texto) {   // sempre com o nome do plugin na frente: um plugin nao pode se passar pelo navegador
  const t = String(texto ?? "").trim(); if (!t) return;   // nunca mostra "undefined" nem um aviso vazio
  const a = $("#aviso-plugin"); a.textContent = `[${quem}] ${t}`; a.hidden = false;
  clearTimeout(avisoTimer); avisoTimer = setTimeout(() => { a.hidden = true; }, Math.min(20000, 5000 + t.length * 70));   // aviso longo fica mais tempo
}
nav.aoMensagemPlugin(m => mostraAviso(String(m.plugin).slice(0, 60), String(m.texto)));
let revisaoId = null, revisaoTipo = "plugin";
const NIVEL_ROTULO = { baixo: "baixo", medio: "médio", alto: "ALTO", critico: "CRÍTICO" };
function restauraBotoes() { $("#revisao-sim").hidden = false; $("#revisao-nao").hidden = false; $("#revisao-nao").textContent = "Cancelar"; }
function abreRevisaoImportar(res) {
  if (!res.ok) { mostraAviso("Importar", res.erro); return; }
  restauraBotoes();
  const r = res.revisao, corpo = $("#revisao-corpo"); revisaoId = r.id; revisaoTipo = "importar";
  $("#revisao-titulo").textContent = `Importar de ${r.fonte.nome}`;
  const opcao = (idc, rot, n, amostra) => el("div", { className: "rev-bloco" }, el("label", { className: "rev-opcao" }, el("input", { type: "checkbox", id: idc, checked: n > 0, disabled: n === 0 }), el("b", { textContent: ` ${rot}: ${n}` })),
    ...amostra.map(x => el("div", { className: "rev-item", textContent: x })));
  corpo.replaceChildren(
    opcao("imp-marc", "Favoritos (viram marcadores, com a pasta de origem)", r.marcadores.n, r.marcadores.amostra),
    opcao("imp-hist", "Histórico (as páginas mais recentes)", r.historico.n, r.historico.amostra),
    r.avisos.length ? el("div", { className: "rev-bloco rev-alerta" }, el("b", { textContent: "Avisos" }), ...r.avisos.map(x => el("div", { className: "rev-item", textContent: x }))) : null,
    el("p", { className: "rev-nota", textContent: "Foi lida só uma CÓPIA: nada foi alterado no outro navegador. Nada será apagado aqui: o que você já tem fica como está e só entra o que é novo. Senhas não são importadas. Os dados ficam só neste computador." }));
  $("#revisao-sim").textContent = "Importar"; $("#revisao-sim").disabled = r.marcadores.n + r.historico.n === 0;
  $("#revisao").hidden = false; nav.paleta(true);
  $("#revisao-nao").focus();
}
function abreRevisao(res) {
  if (res.ok && res.instalado) { mostraAviso("Plugin", mensagemInstalado(res.instalado)); return; }   // modo automatico: instalou sem a tela de revisao
  if (!res.ok) { mostraAviso("Plugin", res.erro); return; }
  restauraBotoes();
  const r = res.revisao, m = r.manifesto, corpo = $("#revisao-corpo");
  revisaoId = r.id; revisaoTipo = "plugin";
  $("#revisao-titulo").textContent = r.tipo === "atualizacao" ? `Atualizar «${m.nome}» ${r.diff?.versao.de} → ${m.versao}` : r.tipo === "igual" ? `«${m.nome}» já está instalado e idêntico` : `Instalar «${m.nome}» ${m.versao}`;
  const linha = (rot, v, mono) => el("div", { className: "rev-linha" }, el("span", { className: "rev-rot", textContent: rot }), el("span", { className: mono ? "rev-mono" : "", textContent: v }));
  const lista = (titulo, itens, classe) => itens.length ? el("div", { className: "rev-bloco " + (classe || "") }, el("b", { textContent: titulo }), ...itens.map(x => el("div", { className: "rev-item", textContent: x }))) : null;
  corpo.replaceChildren(
    m.descricao ? el("p", { textContent: m.descricao }) : null,
    linha("Autor", m.autor || "(não informado)"), linha("Licença", m.licenca || "(não informada)"), linha("Origem", r.origem, true),
    linha("Commit", r.commit || "(pasta local, sem git)", true),
    linha("Arquivos", `${r.arquivos.n} arquivos, ${Math.max(1, Math.round(r.arquivos.bytes / 1024))} KB (código JS: ${Math.round(r.arquivos.js / 1024)} KB)`),
    el("div", { className: "rev-bloco" }, el("b", { textContent: "Este plugin poderá:" }),
      ...(r.permissoes.length ? r.permissoes.map(p => el("div", { className: "rev-perm nivel-" + p.nivel }, el("span", { className: "rev-nivel", textContent: NIVEL_ROTULO[p.nivel] }), el("span", { textContent: p.texto }))) : [el("div", { className: "rev-item", textContent: "nada além de existir (sem permissões)" })])),
    r.diff ? lista("Permissões NOVAS desde a sua aprovação", r.diff.permissoesNovas, "rev-alerta") : null,
    r.diff ? lista("Arquivos novos", r.diff.adicionados) : null, r.diff ? lista("Arquivos alterados", r.diff.alterados, "rev-alerta") : null, r.diff ? lista("Arquivos removidos", r.diff.removidos) : null,
    lista("Avisos", r.avisos, "rev-alerta"),
    !r.diff ? lista("Arquivos", r.lista.concat(r.arquivos.n > r.lista.length ? [`… e mais ${r.arquivos.n - r.lista.length}`] : [])) : null,
    el("p", { className: "rev-nota", textContent: "Nada foi instalado ainda. Só instale se você confia em quem escreveu isto: um plugin com permissões altas pode ver o que você faz no navegador." }));
  $("#revisao-sim").textContent = r.tipo === "atualizacao" ? "Atualizar" : "Instalar"; $("#revisao-sim").disabled = r.tipo === "igual";
  $("#revisao").hidden = false; nav.paleta(true);   // esconde a pagina (a view nativa cobriria esta tela)
  $("#revisao-nao").focus();
}
// ---- pedir uma mudanca ao agente (aprovar o comando, acompanhar, ver o resultado e, se quiser, DESFAZER)
let agenteTexto = "", agenteMudanca = null, agenteAprovId = null, relogioAgente = null;
function abreOverlay(titulo, nos, sim, nao) {
  $("#revisao-titulo").textContent = titulo; $("#revisao-corpo").replaceChildren(...nos.filter(Boolean));
  $("#revisao-sim").hidden = !sim; if (sim) { $("#revisao-sim").textContent = sim; $("#revisao-sim").disabled = false; }
  $("#revisao-nao").hidden = !nao; if (nao) $("#revisao-nao").textContent = nao;
  $("#revisao").hidden = false; nav.paleta(true); (nao ? $("#revisao-nao") : $("#revisao-sim")).focus();
}
// O que a pessoa precisa saber depois de instalar: O QUE foi instalado, COMO usar e ONDE esta (um aviso so "instalado" deixava a pessoa sem saber onde procurar).
function mensagemInstalado(x) {
  const uso = (x.comandos || []).length ? ` Para usar, abra o + e digite: ${x.comandos.map(c => `«${c}»`).join(", ")}.` : x.tema ? " O tema já está valendo." : "";
  return `${x.nome || "plugin"} ${x.versao || ""} instalado.${uso} Arquivos em ${x.pasta || "(pasta de plugins)"}. Para ver ou remover: + > Gerenciar plugins.`.replace(/\s+/g, " ");
}
function fechaOverlayAgente() { clearInterval(relogioAgente); $("#revisao").hidden = true; restauraBotoes(); nav.paleta(false); revisaoTipo = "plugin"; }
async function pedeAgente(texto) {
  agenteTexto = texto; revisaoTipo = "agente-trabalhando"; const t0 = Date.now();
  const contador = el("div", { className: "rev-nota", textContent: "0 s" });
  abreOverlay("O agente está trabalhando…", [el("p", { textContent: `Pedido: ${texto}` }), el("p", { className: "rev-nota", textContent: "Ele lê o AGENTS.md e edita a sua configuração. Costuma levar de 10 a 60 segundos. Cada mudança é fotografada antes, e você poderá desfazer." }), contador], null, "Cancelar");
  clearInterval(relogioAgente); relogioAgente = setInterval(() => { contador.textContent = Math.round((Date.now() - t0) / 1000) + " s"; }, 1000);
  const r = await nav.agentePedir(texto); clearInterval(relogioAgente);
  if (r.precisaAprovar) { const p = await nav.agentePreparar(); if (!p.ok) { fechaOverlayAgente(); mostraAviso("Agente", p.erro); return; } return abreAprovacaoAgente(p.revisao); }
  if (!r.ok && r.erro) { fechaOverlayAgente(); mostraAviso("Agente", r.erro); return; }          // recusado antes de rodar (pedido invalido, ja ha um pedido...)
  if (r.motivo === "cancelado" && !r.podeDesfazer) { fechaOverlayAgente(); mostraAviso("Agente", "pedido cancelado; nada foi alterado"); return; }   // cancelou: so um aviso, sem tela de resultado
  mostraResultadoAgente(r);                                                                        // rodou: mostra o que o agente disse, o motivo da falha e o que mudou
}
function abreAprovacaoAgente(rev) {
  agenteAprovId = rev.id; revisaoTipo = "agente-aprovacao";
  abreOverlay(`Usar o ${rev.agente} para mudar o navegador?`, [
    el("p", { textContent: "Para fazer o seu pedido, o navegador vai rodar o programa abaixo na sua pasta de configuração. É a primeira vez, então a decisão é sua." }),
    el("div", { className: "rev-bloco" }, el("b", { textContent: "Comando exato" }), el("div", { className: "rev-item", textContent: rev.comando })),
    el("div", { className: "rev-bloco" }, el("b", { textContent: "O que ele poderá fazer" }),
      el("div", { className: "rev-item", textContent: "ler e editar arquivos só dentro de " + rev.pasta }), el("div", { className: "rev-item", textContent: "NÃO poderá rodar comandos nem instalar plugins por conta própria" }), el("div", { className: "rev-item", textContent: "usa a sua conta do " + rev.agente + " (conta no seu uso)" })),
    el("p", { className: "rev-nota", textContent: "Antes de cada pedido o navegador tira uma foto da sua personalização, mostra o que mudou depois e deixa você desfazer. Se alguém alterar esta aprovação fora do navegador, ela deixa de valer." })], "Aprovar e continuar", "Cancelar");
}
function mostraResultadoAgente(r) {
  agenteMudanca = r.podeDesfazer ? r.id : null; revisaoTipo = "agente-resultado";
  const lista = (t, itens) => itens.length ? el("div", { className: "rev-bloco" }, el("b", { textContent: t }), ...itens.map(x => el("div", { className: "rev-item", textContent: x }))) : null;
  abreOverlay(r.falhou && !r.podeDesfazer ? "O agente não conseguiu" : r.falhou ? "O agente terminou com problema" : "Pronto", [
    r.motivo ? el("div", { className: "rev-bloco rev-alerta" }, el("b", { textContent: r.motivo })) : null,
    r.saida ? el("div", { className: "rev-bloco" }, el("div", { className: "rev-pre", textContent: r.saida })) : null,
    lista("Arquivos novos", r.diff.adicionados), lista("Arquivos alterados", r.diff.alterados), lista("Arquivos removidos", r.diff.removidos),
    ...r.plugins.map(p => el("div", { className: "rev-bloco" }, el("b", { textContent: `Plugin novo: ${p.id}` }), el("div", { className: "rev-nota", textContent: "Ainda NÃO está instalado. Revise as permissões antes." }),
      el("button", { className: "rev-botao", textContent: "Revisar e instalar…", onclick: () => { fechaOverlayAgente(); nav.instalarPlugin(p.caminho).then(abreRevisao); } }))),
    !r.podeDesfazer && !r.falhou ? el("p", { className: "rev-nota", textContent: "Nada foi alterado." }) : null], r.podeDesfazer ? "Manter" : "Fechar", r.podeDesfazer ? "Desfazer" : null);
}
async function abreConfiguracoes() {   // a engrenagem: a trava de aprovacao e SUA (fica selada fora da pasta que o agente edita)
  const atual = await nav.segurancaLer(); pedirAprov = atual.pedirAprovacao; revisaoTipo = "config";
  const caixa = el("input", { type: "checkbox", id: "cfg-pedir" }); caixa.checked = pedirAprov;
  abreOverlay("Configurações", [
    el("label", { className: "rev-linha", style: "display:flex;gap:10px;align-items:flex-start;cursor:pointer" }, caixa, el("span", {}, el("b", { textContent: "Pedir minha aprovação antes de ligar plugins, boosts e terminais propostos" }),
      el("div", { className: "rev-nota", textContent: pedirAprov ? "Ligado: você vê e aprova cada plugin, boost e terminal antes de valerem." : "Desligado (padrão): plugins que você instala, boosts e terminais que o agente propõe valem sem tela de aprovação." }))),
    el("div", { className: "rev-bloco rev-alerta" }, el("b", { textContent: "Se deixar desligado" }), el("div", { className: "rev-nota", textContent: "Um plugin, boost ou terminal escrito pelo agente de IA (ou por outra pessoa) passa a valer sem você ler. Instalar um plugin continua sendo uma ação sua, e o agente nunca instala nada. Esta escolha fica guardada fora da pasta que o agente edita: ele não consegue mudá-la." }))], "Salvar", "Cancelar");
}
function abreNota(n) {   // leitura; o texto e sempre mostrado como texto (nunca como HTML)
  revisaoId = n.nome; revisaoTipo = "nota-ver";
  abreOverlay(n.titulo, [el("pre", { className: "rev-pre", textContent: n.texto }), el("p", { className: "rev-nota", textContent: "Fica só neste computador. Apagar move a nota para a pasta .removidas, sem destruí-la." })], "Apagar a nota", "Fechar");   // o foco nasce em "Fechar" e Esc fecha: apagar exige clicar de proposito
}
function abreAprovacaoBoost(res) {
  if (!res.ok) { mostraAviso("Boost", res.erro); return; }
  const r = res.revisao; revisaoId = r.id; revisaoTipo = "boost-aprovacao";
  abreOverlay(`Ligar o boost «${r.nome}»?`, [
    el("p", { textContent: "Um boost aplica um estilo (CSS) às páginas dos sites abaixo. Só CSS: nenhum código roda nelas. Fica ligado só para este CSS e estes sites exatos; se o agente mudar qualquer coisa, volta a pedir revisão." }),
    el("div", { className: "rev-bloco" }, el("b", { textContent: "Sites" }), ...r.sites.map(s => el("div", { className: "rev-item", textContent: s }))),
    el("div", { className: "rev-bloco" }, el("b", { textContent: `CSS (${r.linhas} linha${r.linhas > 1 ? "s" : ""})` }), el("pre", { className: "rev-pre", textContent: r.css })),
    el("div", { className: "rev-bloco rev-alerta" }, el("b", { textContent: "Cuidado" }), el("div", { className: "rev-nota", textContent: "Estilo também pode esconder ou disfarçar partes de um site (por exemplo um aviso ou um botão). Confira o CSS antes de ligar." }))], "Ligar", "Cancelar");
}
function abreAprovacaoTerminal(res) {
  if (!res.ok) { mostraAviso("Terminal", res.erro); return; }
  const r = res.revisao; revisaoId = r.id; revisaoTipo = "terminal-aprovacao";
  abreOverlay(`Aprovar o terminal «${r.nome}»?`, [
    el("p", { textContent: "Um terminal só abre depois de você aprovar o comando exato. Esta decisão é sua e fica guardada fora da pasta que o agente de IA pode editar." }),
    el("div", { className: "rev-bloco" }, el("b", { textContent: "Comando exato" }), el("div", { className: "rev-item", textContent: r.comando }), el("div", { className: "rev-item", textContent: `Pasta inicial: ${r.cwd}` })),
    r.origem === "terminais.json" ? el("div", { className: "rev-bloco rev-alerta" }, el("b", { textContent: "Proposto em terminais.json" }), el("div", { className: "rev-nota", textContent: "Esse arquivo pode ter sido escrito pelo seu agente de IA. Confira o comando acima antes de aprovar." })) : null,
    el("div", { className: "rev-bloco rev-alerta" }, el("b", { textContent: "Cuidado" }), el("div", { className: "rev-nota", textContent: "Um terminal pode fazer tudo o que você faz no computador: ler e apagar arquivos, ler senhas guardadas, instalar programas. Aprove só programas em que você confia. Sites e plugins não conseguem abrir terminais." })),
    r.viaShellDeLogin ? el("p", { className: "rev-nota", textContent: "Iniciado pelo shell de login, para o programa achar o mesmo PATH do seu terminal. Os argumentos são passados direto, sem interpretação de shell." }) : null], "Aprovar e abrir", "Cancelar");
}
function fechaRevisao(aceitar) {
  if (revisaoTipo === "agente-trabalhando") { nav.agenteCancelar(); return; }   // a tela fica ate o resultado chegar
  if (revisaoTipo === "config") {
    const valor = $("#cfg-pedir").checked; fechaOverlayAgente();
    if (aceitar) nav.segurancaGravar(valor).then(x => { if (x.ok) pedirAprov = x.pedirAprovacao; mostraAviso("Configurações", x.ok ? (x.pedirAprovacao ? "agora o navegador pede a sua aprovação" : "aprovação automática ligada (padrão)") : x.erro); });
    return;
  }
  if (revisaoTipo === "nota-ver") {
    const nome = revisaoId; fechaOverlayAgente();
    if (aceitar) nav.notasRemover(nome).then(x => mostraAviso("Notas", x.ok ? "nota removida (está em notas/.removidas)" : x.erro));
    return;
  }
  if (revisaoTipo === "boost-aprovacao") {
    const id = revisaoId; fechaOverlayAgente();
    if (aceitar) nav.boostsAprovar(id).then(x => mostraAviso("Boost", x.ok ? "boost ligado" : x.erro));
    return;
  }
  if (revisaoTipo === "terminal-aprovacao") {
    if (!aceitar) { fechaOverlayAgente(); return; }
    const id = revisaoId;
    nav.terminalAprovar(id).then(x => { if (!x.ok) { fechaOverlayAgente(); mostraAviso("Terminal", x.erro); return; } fechaOverlayAgente(); nav.terminalAbrir(x.perfilId).then(y => { if (!y.ok) mostraAviso("Terminal", y.erro); }); });
    return;
  }
  if (revisaoTipo === "agente-aprovacao") {
    if (!aceitar) { fechaOverlayAgente(); return; }
    nav.agenteAprovar(agenteAprovId).then(x => { if (x.ok) pedeAgente(agenteTexto); else { fechaOverlayAgente(); mostraAviso("Agente", x.erro); } });
    return;
  }
  if (revisaoTipo === "agente-resultado") { const id = agenteMudanca; fechaOverlayAgente(); if (!aceitar && id) nav.agenteDesfazer(id).then(x => mostraAviso("Agente", x.ok ? "mudança desfeita" : x.erro)); return; }
  const id = revisaoId, tipo = revisaoTipo, escolha = { marcadores: $("#imp-marc")?.checked === true, historico: $("#imp-hist")?.checked === true };
  revisaoId = null; $("#revisao").hidden = true; nav.paleta(false);
  if (tipo === "importar") {
    if (!aceitar) { nav.importarDescartar(id); return; }
    nav.importarAplicar(id, escolha).then(x => {
      if (!x.ok) { mostraAviso("Importar", x.erro); return; }
      const m = x.resultado.marcadores, h = x.resultado.historico;
      mostraAviso("Importar", [m ? `${m.adicionados} marcadores novos` : null, h ? `${h.adicionados} páginas novas no histórico` : null].filter(Boolean).join(", ") || "nada foi escolhido");
    });
    return;
  }
  nav.decidirPlugin(id, aceitar).then(x => { if (!x.ok) mostraAviso("Plugin", x.erro); else if (aceitar) mostraAviso("Plugin", mensagemInstalado(x)); });
}
$("#revisao-sim").onclick = () => fechaRevisao(true);
$("#revisao-nao").onclick = () => fechaRevisao(false);
$("#revisao").addEventListener("keydown", ev => { if (ev.key === "Escape") { ev.preventDefault(); fechaRevisao(revisaoTipo === "agente-resultado"); } });   // Esc nunca desfaz: no resultado, Esc = manter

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
let modo = "nova", sel = 0, itens = [], sugestoes = [], favs = [], permSite = { host: "", n: 0 }, cmdsPlugin = [], paineisPlugin = [], listaPlugins = [], fontesImportar = [], termLista = { itens: [], recusados: [] }, boostLista = { itens: [], recusados: [] }, arquivoLista = [], notasLista = [], pedirAprov = false;   // sugestoes = historico que casa com o que foi digitado
let pedido = 0;
function buscaSugestoes() { nav.segurancaLer().then(r => { pedirAprov = r.pedirAprovacao; }); nav.notasLista().then(r => { notasLista = r; if (!$("#paleta").hidden) desenhaLista(); }); nav.arquivoLista().then(r => { arquivoLista = r; if (!$("#paleta").hidden) desenhaLista(); }); nav.boostsLista().then(r => { boostLista = r; if (!$("#paleta").hidden) desenhaLista(); }); nav.terminalLista().then(r => { termLista = r; if (!$("#paleta").hidden) desenhaLista(); }); if (modo === "importar") nav.importarFontes().then(r => { fontesImportar = r; if (!$("#paleta").hidden) desenhaLista(); }); nav.comandosPlugins().then(r => { cmdsPlugin = r; if (!$("#paleta").hidden) desenhaLista(); }); nav.paineisPlugins().then(r => { paineisPlugin = r; if (!$("#paleta").hidden) desenhaLista(); }); if (modo === "plugins") nav.listarPlugins().then(r => { listaPlugins = r; if (!$("#paleta").hidden) desenhaLista(); }); { const q = $("#paleta-q").value.trim(), n = pedido + 1; nav.marcadores(q).then(r => { if (n >= pedido && !$("#paleta").hidden) { favs = r; desenhaLista(); } }); } nav.permissoesSite().then(r => { permSite = r; if (!$("#paleta").hidden) desenhaLista(); }); const q = $("#paleta-q").value.trim(), n = ++pedido; nav.historico(q).then(r => { if (n === pedido && !$("#paleta").hidden) { sugestoes = r; desenhaLista(); } }); }
function abrePaleta(m, prefixo = "") {
  modo = m;
  const a = E.abas.find(x => x.id === E.ativa);
  $("#paleta").hidden = false;
  nav.paleta(true);   // esconde a pagina (a view nativa cobriria esta tela)
  $("#paleta-q").placeholder = m === "dividir" ? "Escolha a outra página ou digite um endereço" : m === "plugin-instalar" ? "Cole o endereço https do git ou o caminho da pasta do plugin" : m === "notas" ? "Digite uma nota e Enter para salvar (ou escolha uma para abrir)" : m === "arquivo" ? "Abas arquivadas: escolha uma para reabrir" : m === "boosts" ? "Boosts: estilos por site" : m === "terminais" ? "Escolha um terminal" : m === "agente" ? "Descreva o que você quer mudar no navegador" : m === "importar" ? "Escolha de onde importar" : m === "importar-arquivo" ? "Caminho completo do arquivo do Arc (.md ou .json)" : m === "plugins" ? "Filtrar plugins" : "Pesquise, digite um endereço ou um comando";
  $("#paleta-q").value = prefixo || (m === "atual" && a && a.url !== "about:blank" ? a.url : "");
  sel = 0; sugestoes = []; desenhaLista(); buscaSugestoes();
  $("#paleta-q").focus(); $("#paleta-q").select();
}
function fechaPaleta() { $("#paleta").hidden = true; nav.paleta(false); }
function calculaItens() {
  const q = $("#paleta-q").value.trim(), ql = q.toLowerCase(), r = [];
  const ativaAba = E.abas.find(x => x.id === E.ativa);
  const espNome = (E.espacos.find(x => x.id === E.espaco) || {}).nome;
  if (modo === "notas") {   // texto digitado vira nota (Enter); a lista abaixo busca e abre as existentes
    const pag = E.abas.find(a => a.id === E.ativa);
    if (q) {
      r.push({ rot: `Salvar nota: «${q.length > 60 ? q.slice(0, 60) + "…" : q}»`, dica: "Enter", nota: true, f: () => nav.notasCriar(q).then(x => mostraAviso("Notas", x.ok ? "nota salva" : x.erro)) });
      if (pag && /^https?:/.test(pag.url)) r.push({ rot: "Salvar nota com a página atual", dica: dominio(pag.url), nota: true, f: () => nav.notasCriar(q, { url: pag.url, titulo: pag.titulo }).then(x => mostraAviso("Notas", x.ok ? "nota salva com o endereço da página" : x.erro)) });
    }
    for (const n of notasLista.filter(n => !q || `${n.titulo}\n${n.texto}`.toLowerCase().includes(ql)).slice(0, 30)) r.push({ rot: n.titulo, dica: n.nome.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2}).*/, "$3/$2/$1 $4:$5"), nota: true, f: () => abreNota(n) });
    if (!r.length) r.push({ rot: "Nenhuma nota ainda: digite um texto e Enter", dica: "", info: true, f: () => {} });
    return r;
  }
  if (modo === "arquivo") {
    for (const x of arquivoLista.filter(x => !q || `${x.titulo} ${x.url}`.toLowerCase().includes(ql)).slice(0, 50)) r.push({ rot: x.titulo, dica: `${dominio(x.url) || x.url} · ${new Date(x.em).toLocaleDateString("pt-BR")}`, arq: true, f: () => nav.arquivoReabrir(x.url, x.em).then(y => { if (!y.ok) mostraAviso("Arquivo", y.erro); }) });
    if (arquivoLista.length) r.push({ rot: "Esvaziar o arquivo", dica: `${arquivoLista.length} aba(s); só tira da lista, nada mais`, info: false, f: () => nav.arquivoLimpar().then(() => mostraAviso("Arquivo", "arquivo esvaziado")) });
    else r.push({ rot: "Nenhuma aba arquivada. Para arquivar abas paradas, peça ao agente (faísca) para ligar ajustes.arquivar_apos_horas", dica: "", info: true, f: () => {} });
    return r;
  }
  if (modo === "boosts") {   // CSS por site: o agente propoe em boosts.json, so vale depois da SUA revisao
    for (const b of boostLista.itens.filter(x => !q || x.nome.toLowerCase().includes(ql) || x.sites.some(s => s.includes(ql)))) {
      const sites = b.sites.join(", ");
      if (b.estado === "automatico") { r.push({ rot: `Desligar «${b.nome}»`, dica: `ligado · ${sites}`, boost: true, f: () => nav.boostsLigar(b.nome, false).then(x => mostraAviso("Boost", x.ok ? `«${b.nome}» desligado` : x.erro)) }); continue; }
      if (b.estado === "desligado") { r.push({ rot: `Ligar «${b.nome}»`, dica: `desligado · ${sites}`, boost: true, f: () => nav.boostsLigar(b.nome, true).then(x => mostraAviso("Boost", x.ok ? `«${b.nome}» ligado` : x.erro)) }); continue; }
      if (b.estado === "aprovado" || b.estado === "orfao") r.push({ rot: `Desligar «${b.nome}»`, dica: `${b.estado === "orfao" ? "ligado (não está mais em boosts.json) · " : "ligado · "}${sites}`, boost: true, f: () => nav.boostsRevogar(b.id).then(() => mostraAviso("Boost", `«${b.nome}» desligado`)) });
      else r.push({ rot: `${b.estado === "mudou" ? "O boost mudou: revisar e ligar" : "Revisar e ligar"} «${b.nome}»…`, dica: sites, boost: true, f: () => nav.boostsPreparar(b.nome).then(abreAprovacaoBoost) });
    }
    for (const x of boostLista.recusados) r.push({ rot: `boosts.json: ${x.nome ? "«" + x.nome + "»: " : ""}${x.motivo}`, dica: "recusado", info: true, f: () => {} });
    if (!r.length) r.push({ rot: "Nenhum boost ainda: peça ao agente (faísca), por exemplo «um boost que deixa o exemplo.com em modo leitura»", dica: "", info: true, f: () => {} });
    return r;
  }
  if (modo === "terminais") {   // aprovados abrem; os outros precisam da SUA aprovacao do comando exato antes
    for (const t of termLista.itens.filter(x => !q || x.nome.toLowerCase().includes(ql))) {
      if (termLista.automatico && t.estado !== "aprovado") { r.push({ rot: `Abrir terminal «${t.nome}»`, dica: t.origem === "terminais.json" ? "proposto em terminais.json" : "do navegador", term: true, f: () => nav.terminalAbrirDireto(t.chave).then(x => { if (!x.ok) mostraAviso("Terminal", x.erro); }) }); continue; }
      if (t.estado === "aprovado") { r.push({ rot: `Abrir terminal «${t.nome}»`, dica: t.abertos ? `${t.abertos} aberto(s)` : "aprovado", term: true, f: () => nav.terminalAbrir(t.perfilId).then(x => { if (!x.ok) mostraAviso("Terminal", x.erro); }) });
        r.push({ rot: `   Revogar a aprovação de «${t.nome}»`, dica: "", f: () => nav.terminalRevogar(t.perfilId).then(() => mostraAviso("Terminal", `aprovação de «${t.nome}» revogada`)) }); }
      else r.push({ rot: `${t.estado === "mudou" ? "O comando mudou: revisar e aprovar" : "Revisar e aprovar"} «${t.nome}»…`, dica: t.origem === "terminais.json" ? "proposto em terminais.json" : "do navegador", term: true, f: () => nav.terminalPreparar(t.chave).then(abreAprovacaoTerminal) });
    }
    for (const x of termLista.recusados) r.push({ rot: `terminais.json: ${x.nome ? "«" + x.nome + "»: " : ""}${x.motivo}`, dica: "recusado", info: true, f: () => {} });
    return r;
  }
  if (modo === "agente") { if (q) r.push({ rot: `Pedir ao agente: «${q}»`, dica: "Enter", agente: true, f: () => pedeAgente(q) }); return r; }
  if (modo === "importar") {   // lista so o que EXISTE (nada foi lido ainda); ler uma fonte so acontece ao escolhê-la, e mesmo assim nada e importado antes do seu OK
    for (const f of fontesImportar.filter(x => !q || x.nome.toLowerCase().includes(ql))) r.push({ rot: `Ler favoritos e histórico de ${f.nome}`, dica: "só lê uma cópia", f: () => nav.importarLer(f.id).then(abreRevisaoImportar) });
    if (!q || "arc".includes(ql)) r.push({ rot: "Importar do Arc, escolhendo o arquivo…", dica: "Arc Data Export.md ou StorableSidebar.json", f: () => abrePaleta("importar-arquivo") });
    if (!fontesImportar.length) r.push({ rot: "Nenhum navegador encontrado nos lugares de sempre", dica: "", info: true, f: () => {} });
    return r;
  }
  if (modo === "importar-arquivo") {
    if (q) r.push({ rot: `Ler «${q}»`, dica: "Enter · nada é importado ainda", f: () => nav.importarLer({ arquivo: q }).then(abreRevisaoImportar) });
    return r;
  }
  if (modo === "plugin-instalar") {   // a revisao (permissoes, commit, arquivos) vem ANTES de qualquer instalacao
    if (q) r.push({ rot: `Revisar o plugin «${q}»`, dica: "Enter · nada é instalado ainda", f: () => nav.instalarPlugin(q).then(abreRevisao) });
    return r;
  }
  if (modo === "plugins") {
    for (const p of listaPlugins.filter(x => !q || `${x.nome} ${x.id}`.toLowerCase().includes(ql))) {
      const estado = p.status === "ok" ? (p.ativo ? "ativo" : "desativado") : p.status === "alterado" ? "ALTERADO: desligado até você revisar" : p.status;
      r.push({ rot: `${p.nome} ${p.versao}`, dica: `${estado} · ${p.permissoes.map(x => x.nome).join(", ") || "sem permissões"}`, info: true, f: () => {} });
      if ((p.comandos || []).length) r.push({ rot: `   Comandos: ${p.comandos.join(" · ")}`, dica: "abra o + e digite o nome", info: true, f: () => {} });
      if (p.pasta) r.push({ rot: `   Pasta: ${p.pasta}`, dica: "", info: true, f: () => {} });
      if (p.status === "alterado") r.push({ rot: `   Revisar as mudanças de «${p.nome}»`, dica: "Enter", f: () => nav.acaoPlugin(p.id, "revisar").then(abreRevisao) });
      else if (p.status === "ok") r.push({ rot: `   ${p.ativo ? "Desativar" : "Ativar"} «${p.nome}»`, dica: "", f: () => nav.acaoPlugin(p.id, p.ativo ? "desativar" : "ativar") });
      if (p.origem && p.status !== "ausente") r.push({ rot: `   Atualizar «${p.nome}» (revisa o que mudou)`, dica: p.origem.slice(0, 40), f: () => nav.acaoPlugin(p.id, "atualizar").then(abreRevisao) });
      r.push({ rot: `   Remover «${p.nome}»`, dica: "vai para plugins/.removidos", f: () => nav.acaoPlugin(p.id, "remover").then(x => { if (!x.ok) mostraAviso("Plugin", x.erro); }) });
    }
    if (!listaPlugins.length) r.push({ rot: "Nenhum plugin instalado", dica: "", info: true, f: () => {} });
    return r;
  }
  if (modo === "dividir") {   // escolher a segunda pagina da divisao de tela
    if (q) r.push({ rot: `Abrir «${q}» ao lado`, dica: "Enter", f: () => nav.abrir(q, "dividir") });
    for (const a of E.abas.filter(x => x.id !== E.ativa && x.espaco === E.espaco && (!q || `${x.titulo} ${x.url}`.toLowerCase().includes(ql))).slice(0, 8)) r.push({ rot: `Dividir com ${a.titulo || a.url}`, dica: "aba", ab: a, f: () => nav.dividir(a.id) });
    return r;
  }
  const ehNovoEspaco = /^espa[cç]o\s/i.test(q);
  if (ehNovoEspaco) r.push({ rot: `Criar espaço «${q.replace(/^espa[cç]o\s+/i, "")}»`, dica: "Enter", f: () => nav.criarEspaco(q.replace(/^espa[cç]o\s+/i, "")) });
  else if (q) r.push({ rot: `${modo === "atual" ? "Ir para" : "Abrir"} «${q}»`, dica: "Enter", f: () => nav.abrir(q, modo) });
  if (q.length >= 3 && !ehNovoEspaco) r.push({ rot: `Pedir ao agente: «${q}»`, dica: "muda o navegador · ⌘/Ctrl+Enter", agente: true, f: () => pedeAgente(q) });   // o "+" tambem serve para pedir uma mudanca
  const abas = E.abas.filter(a => a.id !== E.ativa && (!q || `${a.titulo} ${a.url}`.toLowerCase().includes(ql)));
  for (const a of abas.slice(0, 6)) r.push({ rot: a.titulo || a.url, dica: (E.espacos.find(x => x.id === a.espaco)?.nome === espNome ? "" : (E.espacos.find(x => x.id === a.espaco) || {}).nome) || "aba", ab: a, f: () => nav.ativarAba(a.id) });
  const abertas = new Set(E.abas.map(a => a.url));
  for (const m of favs.filter(m => !abertas.has(m.url)).slice(0, 4)) r.push({ rot: m.titulo || m.url, dica: "marcador · " + (m.pasta || dominio(m.url)), fav: true, f: () => nav.abrir(m.url, modo) });
  const nosFavs = new Set(favs.map(m => m.url));
  for (const h of sugestoes.filter(h => !abertas.has(h.url) && !nosFavs.has(h.url)).slice(0, 5)) r.push({ rot: h.titulo || h.url, dica: dominio(h.url), hist: true, f: () => nav.abrir(h.url, modo) });
  for (const p of paineisPlugin.filter(p => !q || `${p.titulo} ${p.pluginNome}`.toLowerCase().includes(ql))) r.push({ rot: `Painel: ${p.titulo}`, dica: `plugin · ${p.pluginNome}`, plug: true, f: () => nav.abrirPainelPlugin(p.plugin, p.id).then(x => { if (!x.ok) mostraAviso(p.pluginNome, x.erro); }) });
  for (const c of cmdsPlugin.filter(c => !q || c.titulo.toLowerCase().includes(ql))) r.push({ rot: c.titulo, dica: `plugin · ${c.pluginNome}`, plug: true, f: () => nav.executarComando(c.plugin, c.id).then(x => { if (!x.ok) mostraAviso(c.pluginNome, x.erro); }) });
  const acoes = [
    { rot: "Configurações de segurança…", f: () => abreConfiguracoes() },
    { rot: "Notas…", f: () => abrePaleta("notas") },
    { rot: "Abas arquivadas…", f: () => abrePaleta("arquivo") },
    { rot: "Boosts: estilos por site…", f: () => abrePaleta("boosts") },
    { rot: "Novo terminal…", f: () => abrePaleta("terminais") },
    { rot: "Pedir uma mudança ao agente…", f: () => abrePaleta("agente") },
    { rot: "Importar de outro navegador…", f: () => abrePaleta("importar") },
    { rot: "Instalar plugin…", f: () => abrePaleta("plugin-instalar") },
    { rot: "Gerenciar plugins…", f: () => abrePaleta("plugins") },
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
    it.ab ? favicon(it.ab) : icone(it.rot.startsWith("Criar espaço") ? "espaco" : it.nota ? "mais" : it.arq ? "relogio" : it.boost ? "faisca" : it.term ? "terminal" : it.agente ? "faisca" : it.plug ? "mais" : it.fav ? "estrela" : it.hist ? "relogio" : it.dica === "comando" ? "mais" : "busca"),
    el("span", { className: "rotulo", textContent: it.rot }), el("span", { className: "dica", textContent: it.dica || "" }))));
}
function executa(i) { const it = itens[i]; if (!it) return; fechaPaleta(); it.f(); }
$("#paleta-q").addEventListener("input", () => { sel = 0; desenhaLista(); buscaSugestoes(); });
$("#paleta-q").addEventListener("keydown", ev => {
  if (ev.key === "Escape") { ev.preventDefault(); fechaPaleta(); }
  else if (ev.key === "ArrowDown") { ev.preventDefault(); sel = (sel + 1) % Math.max(1, itens.length); desenhaLista(); }
  else if (ev.key === "ArrowUp") { ev.preventDefault(); sel = (sel - 1 + itens.length) % Math.max(1, itens.length); desenhaLista(); }
  else if (ev.key === "Enter") { ev.preventDefault(); const aq = (ev.metaKey || ev.ctrlKey) ? itens.findIndex(x => x.agente) : -1; executa(aq >= 0 ? aq : sel); }   // Cmd/Ctrl+Enter: pede ao agente direto
});
$("#paleta").addEventListener("mousedown", ev => { if (ev.target === $("#paleta")) fechaPaleta(); });   // clicar fora fecha

// ---------------------------------------------------------------- ligacoes
for (const [id, nome] of [["#voltar", "voltar"], ["#avancar", "avancar"], ["#recarregar", "recarregar"], ["#voltar2", "voltar"], ["#avancar2", "avancar"], ["#recarregar2", "recarregar"]]) {
  $(id).replaceChildren(icone(nome)); $(id).onclick = () => nav.acao(nome);
}
for (const [id, ic, modo] of [["#terminal", "terminal", "terminais"], ["#terminal2", "terminal", "terminais"], ["#editar", "faisca", "agente"], ["#editar2", "faisca", "agente"], ["#config", "engrenagem", "config"], ["#config2", "engrenagem", "config"]]) { $(id).replaceChildren(icone(ic)); $(id).onclick = () => modo === "config" ? abreConfiguracoes() : abrePaleta(modo); }
$("#pill").onclick = $("#pill2").onclick = () => abrePaleta("atual");
$("#estrela").onclick = $("#estrela2").onclick = () => nav.marcarPagina();
new ResizeObserver(medeArea).observe($("#conteudo"));
nav.aoMudarAbas(desenha);
nav.aoMudarConfig(aplicaConfig);
nav.aoMudarDownloads(desenhaDownloads);
nav.aoAbrirPaleta(m => abrePaleta(m));
nav.aoAbrirConfiguracoes(() => abreConfiguracoes());
nav.pronto().then(r => { if (r.plataforma === "darwin") document.body.classList.add("mac"); if (r.tituloProprio) document.body.classList.add("titulo-proprio"); aplicaConfig(r); });
