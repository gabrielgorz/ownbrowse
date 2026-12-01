// Historico local: funcoes puras (testadas com `npm test`). O arquivo e a memoria ficam no main.js; nada daqui sai da maquina.
const MAX = 5000;   // entradas guardadas (as mais recentes)

// Busca por termos (todos precisam aparecer no titulo ou no endereco), mais recente primeiro. Sem termo: os mais recentes.
function buscaHistorico(entradas, q, limite = 6) {
  const termos = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  const vistos = new Set(), r = [];
  for (const e of [...entradas].sort((a, b) => b.t - a.t)) {
    if (vistos.has(e.url)) continue;
    const alvo = `${e.titulo} ${e.url}`.toLowerCase();
    if (!termos.every(t => alvo.includes(t))) continue;
    vistos.add(e.url);
    r.push({ url: e.url, titulo: e.titulo });
    if (r.length >= limite) break;
  }
  return r;
}
// Mantem so as MAX mais recentes.
function apara(mapa) {
  if (mapa.size <= MAX) return;
  const velhos = [...mapa.values()].sort((a, b) => a.t - b.t).slice(0, mapa.size - MAX);
  for (const e of velhos) mapa.delete(e.url);
}
module.exports = { buscaHistorico, apara, MAX };
