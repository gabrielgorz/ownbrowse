// Marcadores (favoritos globais): regras puras, testadas com `npm test`. A busca reaproveita a do historico (mesmo formato { url, titulo, t }).
const { permitida } = require("./url.js");
const VERSAO = 1, MAX = 5000;

// Le marcadores.json (pode ter sido editado ou corrompido): so http(s), sem repetir endereco, no maximo MAX.
function limpaMarcadores(d) {
  if (!d || typeof d !== "object" || (d.versao !== undefined && d.versao !== VERSAO) || !Array.isArray(d.itens)) return [];
  const vistos = new Set(), r = [];
  for (const e of d.itens) {
    if (!e || typeof e.url !== "string" || !/^https?:\/\//.test(e.url) || !permitida(e.url) || vistos.has(e.url) || !Number.isFinite(e.t)) continue;
    vistos.add(e.url); r.push({ url: e.url, titulo: String(e.titulo || "").slice(0, 200), t: e.t, ...(typeof e.pasta === "string" && e.pasta.trim() ? { pasta: e.pasta.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) } : {}) });
    if (r.length >= MAX) break;
  }
  return r;
}
// Marca se nao estava, desmarca se estava. Devolve a lista nova e se ficou marcada.
function alterna(lista, { url, titulo }, agora) {
  if (!/^https?:\/\//.test(url || "")) return { lista, marcado: false };   // so pagina de verdade
  if (lista.some(e => e.url === url)) return { lista: lista.filter(e => e.url !== url), marcado: false };
  if (lista.length >= MAX) return { lista, marcado: false };
  return { lista: [{ url, titulo: String(titulo || "").slice(0, 200), t: agora }, ...lista], marcado: true };
}
module.exports = { limpaMarcadores, alterna, VERSAO, MAX };
