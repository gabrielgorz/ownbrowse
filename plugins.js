// Plugins: regras PURAS (manifesto, permissoes, caminhos, origem, hash, diff, lock), testadas com `npm test`.
// Tudo que vem de um plugin e dado NAO confiavel: validado aqui antes de qualquer arquivo ser copiado ou codigo ser executado.
const path = require("node:path");
const crypto = require("node:crypto");

const API_PLUGIN = 0;   // contrato dos plugins (manifesto e plugin.*); suba quando mudar de forma incompativel
const LIMITE_ARQUIVOS = 200, LIMITE_BYTES = 5 * 1024 * 1024;
const NIVEIS = ["baixo", "medio", "alto", "critico"];

// Fonte unica das permissoes (o validador, a tela de revisao, o guia e o JSON Schema leem daqui).
const PERMISSOES = {
  comandos: { nivel: "baixo", texto: "adicionar comandos à barra de comandos e rodar código isolado (sem rede, sem arquivos) quando você os usar" },
  "abas.ler": { nivel: "medio", texto: "ler o título e o endereço da aba que você está usando" },
  "abas.controlar": { nivel: "medio", texto: "abrir páginas em abas novas e levar a aba atual a outro endereço" },
  paineis: { nivel: "medio", texto: "abrir páginas do próprio plugin em abas isoladas (sem rede e sem acesso ao navegador); o texto delas pode imitar partes de um site" },
  "interface.estilo": { nivel: "alto", texto: "mudar a aparência de TODA a interface do navegador, inclusive esconder ou disfarçar avisos e botões (como o pedido de permissão de um site)" },
};

const ID = /^[a-z0-9][a-z0-9-]{1,39}$/, ID_CMD = /^[a-z0-9][a-z0-9-]{0,39}$/, VERSAO = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const semControle = s => !/[\u0000-\u001f\u007f]/.test(s);
const texto = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max && semControle(v) ? v.trim() : null;

// Caminho relativo e portatil dentro da pasta do plugin: sem "..", sem barra inicial, sem barra invertida, so caracteres simples.
function caminhoRelativoSeguro(rel, ext) {
  if (typeof rel !== "string" || !rel || rel.length > 100 || rel.startsWith("/") || rel.includes("\\") || !rel.endsWith(ext)) return null;
  const partes = rel.split("/");
  if (partes.some(p => !/^[A-Za-z0-9._-]+$/.test(p) || p === "." || p === ".." || p.startsWith(".git"))) return null;
  return partes.join("/");
}
// Defesa em profundidade: mesmo um caminho "seguro" so vale se, resolvido, ficar DENTRO da base.
function resolveDentro(base, rel) {
  const b = path.resolve(base), p = path.resolve(b, rel);
  return p === b || p.startsWith(b + path.sep) ? p : null;
}

// Valida e LIMPA o manifesto: devolve { manifesto, avisos } ou { erro }. Campos desconhecidos sao descartados.
function validaManifesto(m) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return { erro: "plugin.json precisa ser um objeto" };
  if (m.api !== API_PLUGIN) return { erro: `"api" precisa ser ${API_PLUGIN} (este navegador só entende essa)` };
  if (typeof m.id !== "string" || !ID.test(m.id)) return { erro: '"id" precisa ter 2 a 40 letras minúsculas, números ou hífen' };
  const nome = texto(m.nome, 60); if (!nome) return { erro: '"nome" é obrigatório (até 60 caracteres)' };
  if (typeof m.versao !== "string" || !VERSAO.test(m.versao) || m.versao.length > 40) return { erro: '"versao" precisa ser como 1.0.0' };
  const out = { api: API_PLUGIN, id: m.id, nome, versao: m.versao };
  for (const [k, max] of [["descricao", 300], ["autor", 80], ["licenca", 40]]) {
    if (m[k] === undefined) continue;
    const v = texto(m[k], max); if (!v) return { erro: `"${k}" precisa ser um texto de até ${max} caracteres` };
    out[k] = v;
  }
  if (!Array.isArray(m.permissoes) || m.permissoes.length > 10) return { erro: '"permissoes" precisa ser uma lista (pode ser vazia)' };
  for (const p of m.permissoes) if (typeof p !== "string" || !(p in PERMISSOES)) return { erro: `permissão desconhecida: ${JSON.stringify(p)} (use: ${Object.keys(PERMISSOES).join(", ")})` };
  out.permissoes = [...new Set(m.permissoes)];
  if (m.estilo !== undefined) { const e = caminhoRelativoSeguro(m.estilo, ".css"); if (!e) return { erro: '"estilo" precisa ser um caminho simples terminado em .css, dentro do plugin' }; out.estilo = e; }
  if (m.codigo !== undefined) { const c = caminhoRelativoSeguro(m.codigo, ".js"); if (!c) return { erro: '"codigo" precisa ser um caminho simples terminado em .js, dentro do plugin' }; out.codigo = c; }
  if (m.paineis !== undefined) {
    if (!Array.isArray(m.paineis) || m.paineis.length > 5) return { erro: '"paineis" precisa ser uma lista de até 5' };
    const ids = new Set(); out.paineis = [];
    for (const p of m.paineis) {
      const t = p && texto(p.titulo, 60), arq = p && caminhoRelativoSeguro(p.arquivo, ".html");
      if (!p || typeof p.id !== "string" || !ID_CMD.test(p.id) || !t || ids.has(p.id) || !arq) return { erro: 'cada painel precisa de "id" único, "titulo" e "arquivo" (um .html simples, dentro do plugin)' };
      ids.add(p.id); out.paineis.push({ id: p.id, titulo: t, arquivo: arq });
    }
  }
  if (m.comandos !== undefined) {
    if (!Array.isArray(m.comandos) || m.comandos.length > 20) return { erro: '"comandos" precisa ser uma lista de até 20' };
    const ids = new Set(); out.comandos = [];
    for (const c of m.comandos) {
      const t = c && texto(c.titulo, 60);
      if (!c || typeof c.id !== "string" || !ID_CMD.test(c.id) || !t || ids.has(c.id)) return { erro: 'cada comando precisa de "id" único (letras minúsculas, números, hífen) e "titulo"' };
      ids.add(c.id); out.comandos.push({ id: c.id, titulo: t });
    }
  }
  // coerencia: o que o plugin usa precisa estar declarado (senao a API recusaria depois, de um jeito confuso)
  if (out.estilo && !out.permissoes.includes("interface.estilo")) return { erro: 'usar "estilo" exige a permissão "interface.estilo"' };
  if ((out.codigo || out.comandos?.length) && !out.permissoes.includes("comandos")) return { erro: 'usar "codigo" ou "comandos" exige a permissão "comandos"' };
  if (out.paineis?.length && !out.permissoes.includes("paineis")) return { erro: 'usar "paineis" exige a permissão "paineis"' };
  if (out.comandos?.length && !out.codigo) return { erro: '"comandos" exige "codigo" (o arquivo .js que os executa)' };
  if (out.codigo && !out.comandos?.length) return { erro: '"codigo" sem "comandos": o código só roda quando um comando é usado' };
  const avisos = [];
  if (!out.licenca) avisos.push('não declara "licenca"');
  if (!out.autor) avisos.push('não declara "autor"');
  for (const p of out.permissoes) {
    const usa = p === "interface.estilo" ? !!out.estilo : p === "comandos" ? !!out.codigo : p === "paineis" ? !!out.paineis?.length : true;   // abas.* so se sabe pelo codigo (nao lemos o JS aqui)
    if (!usa) avisos.push(`pede "${p}" mas não declara o que a usa`);
  }
  return { manifesto: out, avisos };
}

// De onde instalar: so uma pasta local ou um endereco https de git. Nada de ssh, git://, ext:: nem argumento disfarcado de URL.
function origemValida(entrada, { permitirFile = false } = {}) {
  const t = typeof entrada === "string" ? entrada.trim() : "";
  if (!t || t.length > 500 || /[\s\u0000-\u001f]/.test(t) || t.startsWith("-")) return null;
  if (path.isAbsolute(t)) return { tipo: "pasta", caminho: path.resolve(t) };
  let u; try { u = new URL(t); } catch { return null; }
  if (u.protocol === "https:" && u.hostname && !u.username && !u.password) return { tipo: "git", url: u.href };
  if (permitirFile && u.protocol === "file:") return { tipo: "git", url: u.href };   // so em teste
  return null;
}

const hashArquivo = buf => crypto.createHash("sha256").update(buf).digest("hex");
// Impressao do conteudo inteiro: muda se QUALQUER arquivo mudar, sumir, aparecer ou for renomeado.
function hashConteudo(entradas) {
  const h = crypto.createHash("sha256");
  for (const e of [...entradas].sort((a, b) => a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)) h.update(`${e.rel}\0${e.sha256}\n`);
  return h.digest("hex");
}
const limitesOk = ({ n, bytes }) => n <= LIMITE_ARQUIVOS && bytes <= LIMITE_BYTES;

// O que mudou entre o que a pessoa aprovou e o que esta sendo oferecido (atualizacao ou arquivo editado).
function diffPlugin(antes, depois) {
  const a = antes.arquivos, b = depois.arquivos;
  const adicionados = [...b.keys()].filter(k => !a.has(k)).sort(), removidos = [...a.keys()].filter(k => !b.has(k)).sort();
  const alterados = [...b.keys()].filter(k => a.has(k) && a.get(k) !== b.get(k)).sort();
  const pa = new Set(antes.manifesto.permissoes), pb = new Set(depois.manifesto.permissoes);
  return { adicionados, removidos, alterados, permissoesNovas: [...pb].filter(p => !pa.has(p)), permissoesRemovidas: [...pa].filter(p => !pb.has(p)),
    versao: { de: antes.manifesto.versao, para: depois.manifesto.versao } };
}
const nivelMaisAlto = perms => perms.reduce((m, p) => Math.max(m, NIVEIS.indexOf(PERMISSOES[p]?.nivel)), -1) < 0 ? "nenhum" : NIVEIS[perms.reduce((m, p) => Math.max(m, NIVEIS.indexOf(PERMISSOES[p]?.nivel)), -1)];

// plugins.lock.json: o que a pessoa APROVOU (permissoes e hash). Pode ter sido editado/corrompido: limpa tudo.
const LOCK_VERSAO = 1;
function limpaLock(d) {
  const plugins = {};
  if (!d || typeof d !== "object" || (d.versao !== undefined && d.versao !== LOCK_VERSAO) || typeof d.plugins !== "object" || d.plugins === null) return { versao: LOCK_VERSAO, plugins };
  for (const [id, p] of Object.entries(d.plugins).slice(0, 200)) {
    if (!ID.test(id) || !p || typeof p !== "object" || !/^[0-9a-f]{64}$/.test(p.hash || "")) continue;
    plugins[id] = { origem: typeof p.origem === "string" ? p.origem.slice(0, 500) : "", commit: /^[0-9a-f]{40}$/.test(p.commit || "") ? p.commit : null,
      versao: typeof p.versao === "string" && VERSAO.test(p.versao) ? p.versao : "0.0.0", aprovadas: (Array.isArray(p.aprovadas) ? p.aprovadas : []).filter(x => x in PERMISSOES),
      hash: p.hash, ativo: p.ativo !== false, instaladoEm: Number.isFinite(p.instaladoEm) ? p.instaladoEm : 0,
      arquivos: Object.fromEntries(Object.entries(p.arquivos && typeof p.arquivos === "object" ? p.arquivos : {}).slice(0, LIMITE_ARQUIVOS).filter(([rel, h]) => typeof rel === "string" && rel.length <= 200 && /^[0-9a-f]{64}$/.test(h))) };
  }
  return { versao: LOCK_VERSAO, plugins };
}
module.exports = { API_PLUGIN, PERMISSOES, NIVEIS, LIMITE_ARQUIVOS, LIMITE_BYTES, LOCK_VERSAO, caminhoRelativoSeguro, resolveDentro, validaManifesto, origemValida,
  hashArquivo, hashConteudo, limitesOk, diffPlugin, nivelMaisAlto, limpaLock };
