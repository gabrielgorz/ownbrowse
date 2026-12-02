// Arquivo de abas: regras PURAS (quais abas arquivar, validar o que foi guardado), testadas com `npm test`.
// Abas soltas paradas ha muito tempo saem da barra lateral e ficam num arquivo que se reabre quando quiser; nada e apagado.
const { permitida } = require("./url.js");

const MAX_ARQUIVO = 500;
const web = u => typeof u === "string" && /^https?:\/\//i.test(u) && permitida(u);   // so paginas de verdade (about:blank nao tem o que guardar)
const limpaTitulo = t => String(t ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);

// Quais abas arquivar: soltas (nao fixas), de pagina (nao terminal), http(s), paradas ha `horas`, que nao sao a ativa, nem estao na divisao, carregando ou tocando som.
function escolheParaArquivar(abas, { agora, horas, ativa, divisao = [], tocando = () => false }) {
  if (!(horas > 0)) return [];
  return abas.filter(a => !a.fixa && a.tipo !== "terminal" && a.id !== ativa && !divisao.includes(a.id) && !a.carregando && web(a.url) && agora - a.ultimoUso >= horas * 3600000 && !tocando(a));
}
// O que se le do disco e dado: so entradas com endereco http(s) valido, titulo limpo, no maximo MAX_ARQUIVO (as mais novas).
function limpaArquivo(json) {
  const lista = Array.isArray(json?.abas) ? json.abas : [];
  return lista.filter(x => x && web(x.url) && Number.isFinite(x.em)).map(x => ({ url: x.url, titulo: limpaTitulo(x.titulo) || x.url, em: x.em })).slice(0, MAX_ARQUIVO);
}
// Acrescenta no comeco (mais nova primeiro); o mesmo endereco nao se repete (fica o mais novo); corta no maximo.
function adiciona(arquivo, novas) {
  const vistos = new Set(), r = [];
  for (const x of [...novas.map(a => ({ url: a.url, titulo: limpaTitulo(a.titulo) || a.url, em: a.em })), ...arquivo]) { if (vistos.has(x.url)) continue; vistos.add(x.url); r.push(x); }
  return r.slice(0, MAX_ARQUIVO);
}
module.exports = { MAX_ARQUIVO, escolheParaArquivar, limpaArquivo, adiciona, limpaTitulo };
