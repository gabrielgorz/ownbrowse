// Downloads: funcoes puras (testadas com `npm test`). O nome do arquivo vem do SITE, entao e dado nao confiavel:
// nunca pode sair da pasta de downloads nem ter caracter que o sistema recusa.
const path = require("node:path");

function nomeSeguro(bruto) {
  let n = path.basename(String(bruto || "").replace(/\\/g, "/"));            // "../../x" e "C:\\x" viram so "x"
  n = n.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").replace(/^[. ]+/, "").replace(/[. ]+$/, "");   // controle e proibidos no Windows; sem ponto/espaco nas pontas
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = "_" + n;         // nomes reservados do Windows
  if (n.length > 150) { const ext = path.extname(n).slice(0, 20); n = n.slice(0, 150 - ext.length) + ext; }
  return n || "download";
}
// Se ja existe, acrescenta " (1)", " (2)"... antes da extensao.
function unico(dir, nome, existe) {
  if (!existe(path.join(dir, nome))) return nome;
  const ext = path.extname(nome), base = nome.slice(0, nome.length - ext.length);
  for (let i = 1; i < 1000; i++) { const c = `${base} (${i})${ext}`; if (!existe(path.join(dir, c))) return c; }
  return `${base} (${Date.now()})${ext}`;
}
module.exports = { nomeSeguro, unico };
