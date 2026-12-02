// Boosts: CSS por site, regras PURAS (validar propostas, casar o site, achar o aprovado), testadas com `npm test`.
// boosts.json fica na pasta que o agente de IA escreve: e PROPOSTA, dado nao confiavel. So vira estilo numa pagina depois de a pessoa aprovar
// o CSS exato para os sites exatos (aprovacao selada fora dessa pasta, em boostshost.js). So CSS: nenhum JavaScript roda na pagina.
const crypto = require("node:crypto");
const { canonico } = require("./selos.js");

const MAX_BOOSTS = 30, MAX_SITES = 10, MAX_CSS = 20000;
const CONTROLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;            // \n \r \t sao permitidos no CSS
const HOST_NOME = /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;      // exemplo.com ou *.exemplo.com (sem esquema, porta nem caminho)
const HOST_LOCAL = /^(localhost|(\d{1,3}\.){3}\d{1,3})$/;                                // para quem desenvolve: localhost ou um IPv4 exato (sem coringa)
const HOST = { test: h => HOST_NOME.test(h) || HOST_LOCAL.test(h) };

// O CSS pode ler/enviar dados da pagina sem JavaScript (url(...) em seletor de atributo) e carregar mais CSS (@import): fica so o que e visual e local.
const PROIBIDO_NO_CSS = [
  [/@import/i, "@import (carrega CSS de fora)"],
  [/url\s*\(\s*(?!["']?data:image\/)/i, "url() que não seja uma imagem data: (pode enviar dados da página para fora)"],
  [/image-set\s*\(|-webkit-image-set/i, "image-set()"],
  [/@font-face/i, "@font-face"],
  [/expression\s*\(|behavior\s*:|-moz-binding|javascript:/i, "script em CSS"],
  [/<\/?style|<\/?script|<!--/i, "marcação HTML dentro do CSS"],
];
const semComentarios = css => css.replace(/\/\*[\s\S]*?\*\//g, " ");          // o filtro olha o CSS sem comentarios (e o CSS inteiro tambem: um comentario nao esconde nada)
// CSS pode escrever "u\72l(" (escape): qualquer barra invertida fora de um valor de content e recusada de vez.
const TEM_ESCAPE = /\\/;

function validaProposta(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return { erro: "cada boost precisa ser um objeto" };
  const nome = typeof p.nome === "string" ? p.nome.trim() : "";
  if (!nome || nome.length > 40 || CONTROLE.test(nome) || /[\r\n]/.test(nome)) return { erro: '"nome" precisa ter de 1 a 40 caracteres, em uma linha' };
  const sites = p.sites;
  if (!Array.isArray(sites) || !sites.length || sites.length > MAX_SITES) return { erro: `"sites" de «${nome}» precisa ser uma lista de 1 a ${MAX_SITES} sites` };
  const limpos = [];
  for (const s of sites) {
    const h = typeof s === "string" ? s.trim().toLowerCase() : "";
    if (!HOST.test(h)) return { erro: `site inválido em «${nome}»: use exemplo.com ou *.exemplo.com (sem https://, porta nem caminho)` };
    if (!limpos.includes(h)) limpos.push(h);
  }
  const css = p.css;
  if (typeof css !== "string" || !css.trim() || css.length > MAX_CSS || CONTROLE.test(css)) return { erro: `"css" de «${nome}» precisa ser um texto de até ${MAX_CSS} caracteres` };
  if (TEM_ESCAPE.test(css)) return { erro: `"css" de «${nome}» tem uma barra invertida (\\): não é aceita, porque esconde palavras proibidas` };
  const visivel = semComentarios(css);
  for (const [re, nomeRegra] of PROIBIDO_NO_CSS) if (re.test(visivel) || re.test(css)) return { erro: `"css" de «${nome}» usa ${nomeRegra}: só CSS visual e local é aceito` };
  return { boost: { nome, sites: limpos, css } };
}
function limpaPropostas(json) {
  const lista = Array.isArray(json) ? json : (json && Array.isArray(json.boosts) ? json.boosts : null);
  if (!lista) return { validos: [], recusados: json === undefined || json === null ? [] : [{ motivo: "boosts.json precisa ser uma lista de boosts" }] };
  const validos = [], recusados = [], nomes = new Set();
  for (const p of lista.slice(0, MAX_BOOSTS * 2)) {
    const r = validaProposta(p);
    if (r.erro) { recusados.push({ nome: typeof p?.nome === "string" ? p.nome.slice(0, 40) : undefined, motivo: r.erro }); continue; }
    if (nomes.has(r.boost.nome.toLowerCase())) { recusados.push({ nome: r.boost.nome, motivo: "nome repetido" }); continue; }
    if (validos.length >= MAX_BOOSTS) { recusados.push({ nome: r.boost.nome, motivo: `mais de ${MAX_BOOSTS} boosts` }); continue; }
    nomes.add(r.boost.nome.toLowerCase()); validos.push(r.boost);
  }
  return { validos, recusados };
}

const idDe = ({ sites, css }) => crypto.createHash("sha256").update(canonico({ sites, css })).digest("hex").slice(0, 16);
// "exemplo.com" casa so ele; "*.exemplo.com" casa os subdominios (nao o proprio exemplo.com: liste os dois se quiser).
function casaSite(padrao, host) {
  host = String(host || "").toLowerCase().replace(/\.$/, "");
  return padrao.startsWith("*.") ? host.endsWith(padrao.slice(1)) && host.length > padrao.length - 1 : host === padrao;
}
const hostDe = url => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname : null; } catch { return null; } };
const cssParaUrl = (aprovados, url) => { const h = hostDe(url); return h ? aprovados.filter(b => b.sites.some(s => casaSite(s, h))).map(b => b.css).join("\n") : ""; };
// Compara uma proposta com o aprovado: "aprovado" | "mudou" (mesmo nome, outro CSS ou outros sites) | "nova".
function estadoDaProposta(aprovados, proposta) {
  const igual = aprovados.find(a => a.nome === proposta.nome && a.id === idDe(proposta));
  if (igual) return { estado: "aprovado", boost: igual };
  return aprovados.some(a => a.nome.toLowerCase() === proposta.nome.toLowerCase()) ? { estado: "mudou" } : { estado: "nova" };
}
module.exports = { MAX_BOOSTS, MAX_SITES, MAX_CSS, validaProposta, limpaPropostas, idDe, casaSite, hostDe, cssParaUrl, estadoDaProposta };
