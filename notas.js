// Notas: regras PURAS (nomes seguros, titulo, limpeza, busca), testadas com `npm test`.
// Cada nota e um arquivo .md simples em userData/notas/ (privado: fora da pasta de configuracao que o agente de IA edita).
const MAX_TEXTO = 20000, MAX_NOTAS = 1000;
const NOME = /^\d{8}-\d{6}(-[a-z0-9]{1,40}(-[a-z0-9]{1,40})*)?\.md$/;      // so nomes que o proprio navegador gera: nenhum caminho, nenhum ".."

const nomeValido = n => typeof n === "string" && n.length <= 120 && NOME.test(n);
const pad = n => String(n).padStart(2, "0");
const slug = t => String(t).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
// Nome: data-hora + um pedaco do inicio do texto; se ja existir, o chamador passa `existe` e ganha -2, -3...
function nomeDoArquivo(texto, agora, existe = () => false) {
  const d = new Date(agora), base = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`, s = slug(texto);
  for (let i = 1; i < 1000; i++) { const n = `${base}${s ? "-" + s : ""}${i > 1 ? "-" + i : ""}.md`; if (!existe(n)) return n; }
  throw new Error("muitas notas no mesmo segundo");
}
// Texto vindo da tela ou do disco e dado: sem controle (menos \n e \t), limite de tamanho.
function limpaTexto(t) { return typeof t === "string" ? t.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, MAX_TEXTO).trim() : ""; }
const tituloDe = t => { const l = limpaTexto(t).split("\n").map(x => x.replace(/^#+\s*/, "").trim()).find(Boolean) || "(sem texto)"; return l.slice(0, 80); };
// Corpo da nota: o texto e, se veio de uma pagina, o endereco (so http(s)) e o titulo dela no fim.
function montaNota(texto, pagina) {
  const t = limpaTexto(texto); if (!t) return "";
  const url = pagina && typeof pagina.url === "string" && /^https?:\/\//i.test(pagina.url) ? pagina.url.slice(0, 500) : "";
  return url ? `${t}\n\n---\nPágina: ${limpaTexto(pagina.titulo || "").replace(/\n/g, " ").slice(0, 200) || url}\n${url}` : t;
}
const busca = (notas, q) => { const s = String(q || "").toLowerCase().trim(); return s ? notas.filter(n => `${n.titulo}\n${n.texto}`.toLowerCase().includes(s)) : notas; };
module.exports = { MAX_TEXTO, MAX_NOTAS, nomeValido, nomeDoArquivo, limpaTexto, tituloDe, montaNota, busca, slug };
