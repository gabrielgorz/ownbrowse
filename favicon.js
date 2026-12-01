// Icones de sites: o processo principal os busca e entrega prontos (data:) a interface, que nao tem acesso nenhum a rede.
// Funcoes puras, testadas com `npm test`. O conteudo vem de um site (dado nao confiavel): tipo e tamanho sao limitados.
const crypto = require("node:crypto");
const LIMITE = 100 * 1024;   // bytes
const MIMES = new Set(["image/png", "image/x-icon", "image/vnd.microsoft.icon", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]);   // SVG em <img> nao executa script
const mimeValido = ct => { const m = String(ct || "").split(";")[0].trim().toLowerCase(); return MIMES.has(m) ? m : null; };
const paraDataUrl = (mime, bytes) => `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
const chave = url => crypto.createHash("sha1").update(String(url)).digest("hex");
// So um data: de imagem e de tamanho razoavel serve para a interface (le do cache em disco, que pode ter sido alterado).
const dataUrlOk = d => typeof d === "string" && /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(d) && d.length <= LIMITE * 1.4 + 64;
module.exports = { LIMITE, mimeValido, paraDataUrl, chave, dataUrlOk };
