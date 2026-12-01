// Importar de outros navegadores: regras PURAS (formatos, datas, limpeza, fusao), testadas com `npm test`.
// Tudo que vem de outro programa e dado NAO confiavel: so entra http(s), tamanhos limitados, quantidades limitadas. Nada aqui toca em arquivo.
const { permitida } = require("./url.js");
const { MAX } = require("./marcadores.js");

const LIMITE_HISTORICO = 5000, LIMITE_MARCADORES = MAX, PROFUNDIDADE = 20;
const MS_1601_ATE_1970 = 11644473600000;   // Chrome conta microssegundos desde 1601-01-01
const MIN_T = Date.UTC(2000, 0, 1);        // data anterior a isso e lixo

// Datas dos outros navegadores -> milissegundos desde 1970. Fora de uma faixa razoavel = 0 (desconhecida).
const faixa = (ms, agora) => Number.isFinite(ms) && ms >= MIN_T && ms <= agora + 86400000 ? Math.round(ms) : 0;
const webkitParaMs = (us, agora = Date.now()) => faixa(Number(us) / 1000 - MS_1601_ATE_1970, agora);
const firefoxParaMs = (us, agora = Date.now()) => faixa(Number(us) / 1000, agora);
const arcParaMs = (s, agora = Date.now()) => faixa((Number(s) + 978307200) * 1000, agora);   // Apple Core Data: segundos desde 2001-01-01

// Uma entrada limpa ou null: so http(s), URL e titulo com tamanho maximo, pasta opcional.
function limpaEntrada({ url, titulo, t, pasta }) {
  if (typeof url !== "string" || url.length > 2000 || !/^https?:\/\//i.test(url) || !permitida(url)) return null;
  const e = { url, titulo: String(titulo ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200), t: Number.isFinite(t) && t > 0 ? t : 0 };
  if (pasta) e.pasta = String(pasta).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  return e;
}
const semRepetir = lista => { const v = new Set(); return lista.filter(e => e && !v.has(e.url) && v.add(e.url)); };

// ---------------------------------------------------------------- Chromium (Chrome, Chromium, Edge, Brave)
const RAIZES_CHROMIUM = { bookmark_bar: "Barra de favoritos", other: "Outros favoritos", synced: "Favoritos do celular" };
function chromiumMarcadores(json, agora = Date.now()) {
  const saida = [];
  const anda = (no, caminho, nivel) => {
    if (!no || typeof no !== "object" || nivel > PROFUNDIDADE || saida.length >= LIMITE_MARCADORES) return;
    if (no.type === "url") { const e = limpaEntrada({ url: no.url, titulo: no.name, t: webkitParaMs(no.date_added, agora), pasta: caminho.join(" / ") }); if (e) saida.push(e); return; }
    const filhos = Array.isArray(no.children) ? no.children : [];
    const proximo = no.name && nivel > 0 ? [...caminho, String(no.name).slice(0, 80)] : caminho;
    for (const f of filhos) anda(f, proximo, nivel + 1);
  };
  const raizes = json && typeof json === "object" && json.roots && typeof json.roots === "object" ? json.roots : {};
  for (const [chave, rotulo] of Object.entries(RAIZES_CHROMIUM)) if (raizes[chave]) anda(raizes[chave], [rotulo], 0);   // o rotulo da raiz abre o caminho da pasta
  return semRepetir(saida);
}
// Linhas de `urls`: { url, title, last_visit_time }. Ja vem ordenadas e limitadas pela consulta, mas conferimos de novo.
const chromiumHistorico = (linhas, agora = Date.now()) => semRepetir((Array.isArray(linhas) ? linhas : []).slice(0, LIMITE_HISTORICO * 2).map(l => limpaEntrada({ url: l.url, titulo: l.title, t: webkitParaMs(l.last_visit_time, agora) })).filter(e => e && e.t > 0)).slice(0, LIMITE_HISTORICO);

// ---------------------------------------------------------------- Firefox (places.sqlite)
const RAIZES_FIREFOX = { menu________: "Menu de favoritos", toolbar_____: "Barra de favoritos", unfiled_____: "Outros favoritos", mobile______: "Favoritos do celular" };
// Linhas de moz_bookmarks juntas com moz_places: { id, type, parent, title, dateAdded, guid, url }. Calcula o caminho das pastas e ignora as etiquetas (tags).
function firefoxMarcadores(linhas, agora = Date.now()) {
  const porId = new Map(); for (const l of Array.isArray(linhas) ? linhas.slice(0, 200000) : []) if (l && Number.isFinite(l.id)) porId.set(l.id, l);
  const caminho = l => {   // sobe os pais; devolve null se passa pelas etiquetas (tags), que repetiriam cada marcador
    const nomes = []; let atual = porId.get(l.parent), passos = 0;
    while (atual && passos++ < PROFUNDIDADE) {
      if (atual.guid === "tags________") return null;
      nomes.unshift(RAIZES_FIREFOX[atual.guid] || String(atual.title || "").slice(0, 80)); if (atual.guid === "root________") nomes.shift();
      atual = porId.get(atual.parent);
    }
    return nomes.filter(Boolean);
  };
  const saida = [];
  for (const l of porId.values()) {
    if (l.type !== 1 || typeof l.url !== "string" || saida.length >= LIMITE_MARCADORES) continue;
    const c = caminho(l); if (!c) continue;
    const e = limpaEntrada({ url: l.url, titulo: l.title, t: firefoxParaMs(l.dateAdded, agora), pasta: c.join(" / ") }); if (e) saida.push(e);
  }
  return semRepetir(saida);
}
const firefoxHistorico = (linhas, agora = Date.now()) => semRepetir((Array.isArray(linhas) ? linhas : []).slice(0, LIMITE_HISTORICO * 2).map(l => limpaEntrada({ url: l.url, titulo: l.title, t: firefoxParaMs(l.last_visit_date, agora) })).filter(e => e && e.t > 0)).slice(0, LIMITE_HISTORICO);

// ---------------------------------------------------------------- Arc (TOLERANTE: o formato interno nao e documentado e muda entre versoes)
// "Arc Data Export.md": um trecho por espaco, com links. Aceita qualquer titulo (#) como pasta e qualquer link markdown ou URL solta.
function arcMarkdown(texto) {
  const saida = []; let pasta = "";
  for (const linha of String(texto ?? "").slice(0, 20_000_000).split(/\r?\n/)) {
    const h = linha.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (h) { pasta = h[1].replace(/[*_`]/g, "").slice(0, 80); continue; }
    let achou = false;
    for (const m of linha.matchAll(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) { achou = true; const e = limpaEntrada({ url: m[2], titulo: m[1], t: 0, pasta }); if (e) saida.push(e); }
    if (!achou) { const m = linha.match(/(?:^|\s)(https?:\/\/\S+)/); if (m) { const e = limpaEntrada({ url: m[1].replace(/[)>.,;]+$/, ""), titulo: "", t: 0, pasta }); if (e) saida.push(e); } }
    if (saida.length >= LIMITE_MARCADORES) break;
  }
  return semRepetir(saida);
}
// StorableSidebar.json: procura, em qualquer lugar do arquivo, objetos com `savedURL` (e `savedTitle`), sem depender da estrutura.
function arcJson(obj, agora = Date.now()) {
  const saida = []; let visitados = 0;
  const anda = (v, nivel) => {
    if (!v || typeof v !== "object" || nivel > 60 || ++visitados > 2_000_000 || saida.length >= LIMITE_MARCADORES) return;
    if (!Array.isArray(v) && typeof v.savedURL === "string") { const e = limpaEntrada({ url: v.savedURL, titulo: v.savedTitle ?? v.title, t: arcParaMs(v.createdAt, agora), pasta: "Arc" }); if (e) saida.push(e); }
    for (const x of Array.isArray(v) ? v : Object.values(v)) anda(x, nivel + 1);
  };
  anda(obj, 0);
  return semRepetir(saida);
}

// ---------------------------------------------------------------- fusao: NUNCA apaga nem altera o que ja existe
// Marcadores: os que ja existem ficam como estao e na mesma ordem; os novos (endereco que ainda nao esta) entram depois, os mais recentes primeiro.
function fundeMarcadores(existentes, novos, max = LIMITE_MARCADORES) {
  const tem = new Set(existentes.map(m => m.url));
  const entram = novos.filter(n => !tem.has(n.url)).sort((a, b) => b.t - a.t);
  const lista = [...existentes, ...entram].slice(0, max);
  return { lista, adicionados: lista.length - existentes.length, descartadosPorLimite: existentes.length + entram.length - lista.length };
}
// Historico (Map url -> entrada): endereco novo entra; endereco que ja existe fica com a data MAIS RECENTE e o titulo que ja tinha (se tinha).
function fundeHistorico(mapa, novos) {
  let adicionados = 0, atualizados = 0;
  for (const n of novos) {
    const e = mapa.get(n.url);
    if (!e) { mapa.set(n.url, { url: n.url, titulo: n.titulo, t: n.t }); adicionados++; }
    else if (n.t > e.t) { e.t = n.t; if (!e.titulo) e.titulo = n.titulo; atualizados++; }
  }
  return { adicionados, atualizados };
}
// Para a tela de revisao: contagens e alguns exemplos (so titulo e dominio, nunca a URL inteira).
function amostra(entradas, n = 4) {
  return entradas.slice(0, n).map(e => { let d = ""; try { d = new URL(e.url).hostname.replace(/^www\./, ""); } catch { /* sem dominio */ } return `${e.titulo || d}${e.titulo && d ? ` (${d})` : ""}`; });
}
module.exports = { LIMITE_HISTORICO, LIMITE_MARCADORES, webkitParaMs, firefoxParaMs, arcParaMs, limpaEntrada, chromiumMarcadores, chromiumHistorico, firefoxMarcadores, firefoxHistorico, arcMarkdown, arcJson, fundeMarcadores, fundeHistorico, amostra };
