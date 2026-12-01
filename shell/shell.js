// Interface do navegador. Fala com o processo principal so por `window.nav` (preload.js). Sem innerHTML: so DOM.
const $ = s => document.querySelector(s);
const el = (tag, props = {}, ...filhos) => { const e = Object.assign(document.createElement(tag), props); e.append(...filhos.filter(Boolean)); return e; };
let ativa = null;

function desenhaAbas({ abas, ativa: id }) {
  ativa = id;
  const nova = el("button", { id: "nova", title: "Nova aba", textContent: "+", onclick: () => nav.novaAba() });
  $("#abas").replaceChildren(...abas.map(a => el("div", { className: "aba" + (a.id === id ? " ativa" : "") + (a.dormindo ? " dormindo" : ""), title: (a.dormindo ? "Dormindo (sem memoria usada) · " : "") + a.url, onclick: () => nav.ativarAba(a.id) },
    a.carregando && el("span", { className: "gira" }),
    el("span", { className: "titulo", textContent: a.titulo || a.url }),
    el("button", { className: "fechar", title: "Fechar aba", textContent: "×", onclick: e => { e.stopPropagation(); nav.fecharAba(a.id); } }))), nova);
  const a = abas.find(x => x.id === id);
  if (a && document.activeElement !== $("#endereco")) $("#endereco").value = a.url === "about:blank" ? "" : a.url;
}
function aplicaConfig({ ajustes, css, erros }) {
  if (ajustes) document.body.dataset.abas = ajustes.abas;
  $("#estilo-usuario").textContent = css || "";
  const e = $("#erro"); e.hidden = !(erros && erros.length); e.textContent = (erros || []).join("\n");
  medeArea();   // mudar layout muda onde a pagina da aba deve ser desenhada
}
// O processo principal desenha a pagina por cima de #conteudo: diga a ele onde esse retangulo esta.
// (DOMRect nao atravessa a ponte segura: perde os campos. Por isso vai um objeto simples.)
function medeArea() { requestAnimationFrame(() => { const r = $("#conteudo").getBoundingClientRect(); nav.area({ x: r.x, y: r.y, width: r.width, height: r.height }); }); }

$("#endereco").addEventListener("keydown", e => { if (e.key === "Enter") { nav.ir(e.target.value); e.target.blur(); } });
$("#endereco").addEventListener("focus", e => e.target.select());
$("#voltar").onclick = () => nav.acao("voltar");
$("#avancar").onclick = () => nav.acao("avancar");
$("#recarregar").onclick = () => nav.acao("recarregar");
new ResizeObserver(medeArea).observe($("#conteudo"));
nav.aoMudarAbas(desenhaAbas);
nav.aoMudarConfig(aplicaConfig);
nav.aoFocarEndereco(() => $("#endereco").focus());
nav.pronto().then(aplicaConfig);
