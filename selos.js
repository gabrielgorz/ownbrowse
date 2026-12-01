// Selos: uma aprovacao so vale se foi gravada PELO navegador. Regras puras, testadas com `npm test`.
// Problema que resolve: o agente de IA escreve na pasta de configuracao. Sem selo, ele poderia editar um plugin, recalcular o hash e
// reescrever o lock, e a "aprovacao" passaria. O selo e um HMAC cuja chave fica FORA dessa pasta (na pasta de dados do app).
const crypto = require("node:crypto");

// JSON canonico: chaves em ordem, para o mesmo conteudo dar sempre o mesmo selo.
function canonico(v) {
  if (Array.isArray(v)) return `[${v.map(canonico).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonico(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
const novaChave = () => crypto.randomBytes(32).toString("hex");
const chaveOk = c => typeof c === "string" && /^[0-9a-f]{64}$/.test(c);
const sela = (chave, objeto) => crypto.createHmac("sha256", Buffer.from(chave, "hex")).update(canonico(objeto)).digest("hex");
// Comparacao em tempo constante; falso para qualquer coisa que nao seja um selo valido.
function confere(chave, objeto, selo) {
  if (!chaveOk(chave) || typeof selo !== "string" || !/^[0-9a-f]{64}$/.test(selo)) return false;
  const a = Buffer.from(sela(chave, objeto), "hex"), b = Buffer.from(selo, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
module.exports = { canonico, novaChave, chaveOk, sela, confere };
