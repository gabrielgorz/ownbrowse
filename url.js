// Funcoes puras (testadas com `npm test`). Nada aqui toca o Electron.
const SEGURO = new Set(["http:", "https:"]);

// O que o usuario digitou na barra -> URL, ou null se nao pode abrir.
function resolve(entrada, modeloBusca) {
  const t = String(entrada || "").trim();
  if (!t) return null;
  if (t === "about:blank") return t;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[\w.-]+:\d+(\/|$)/.test(t)) {   // tem esquema (e nao e "host:porta")
    try { const u = new URL(t); return SEGURO.has(u.protocol) ? u.href : null; } catch { return null; }
  }
  if (!/\s/.test(t) && (/^localhost(:\d+)?(\/|$)/i.test(t) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$|\?|#)/.test(t))) {
    const local = /^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(t);
    try { return new URL((local ? "http://" : "https://") + t).href; } catch { return null; }
  }
  return String(modeloBusca || "https://duckduckgo.com/?q=%s").replace("%s", encodeURIComponent(t));
}

// Navegacao permitida dentro de uma aba (file:, javascript:, data: e afins ficam de fora).
function permitida(url) {
  try { const u = new URL(url); return SEGURO.has(u.protocol) || url === "about:blank"; } catch { return false; }
}

// Valida os arquivos de config. Devolve {ok, erro}. Aceitador de tecla: formato do Electron.
const ACOES = ["nova-aba", "fechar-aba", "foco-endereco", "paleta-nova-aba", "paleta-endereco", "fixar-aba", "espaco-proximo", "recarregar", "voltar", "avancar", "aba-proxima", "aba-anterior", "inspecionar-interface"];
function validaAjustes(a) {
  if (!a || typeof a !== "object") return "ajustes.json precisa ser um objeto";
  if (!["arc", "topo"].includes(a.abas)) return 'ajustes.abas precisa ser "arc" ou "topo"';
  if (typeof a.busca !== "string" || !a.busca.includes("%s") || !permitida(a.busca.replace("%s", "x"))) return "ajustes.busca precisa ser uma URL http(s) com %s";
  if (!permitida(a.inicio)) return "ajustes.inicio precisa ser uma URL http(s)";
  if (a.dormir_apos_min !== undefined && !(typeof a.dormir_apos_min === "number" && a.dormir_apos_min >= 0 && a.dormir_apos_min <= 10080)) return "ajustes.dormir_apos_min precisa ser um numero de minutos entre 0 (desligado) e 10080";
  return null;
}
function validaTeclas(t) {
  if (!t || typeof t !== "object" || Array.isArray(t)) return "teclas.json precisa ser um objeto { tecla: acao }";
  for (const [k, v] of Object.entries(t)) {
    if (!ACOES.includes(v)) return `acao desconhecida em "${k}": ${v} (use: ${ACOES.join(", ")})`;
    if (!/^(CommandOrControl|CmdOrCtrl|Ctrl|Control|Alt|Shift|Cmd|Command|Super)(\+(CommandOrControl|CmdOrCtrl|Ctrl|Control|Alt|Shift|Cmd|Command|Super))*\+[\w`\[\]\;',./=-]+$/i.test(k)) return `tecla invalida: ${k}`;
  }
  return null;
}

// Estado que sobrevive ao fechar o navegador (espacos e abas fixas). Le de um arquivo que pode ter sido editado/corrompido: limpa tudo.
const COR = /^#[0-9a-f]{6}$/i;
function limpaEstado(d) {
  if (!d || !Array.isArray(d.espacos)) return null;
  const espacos = d.espacos.filter(e => e && Number.isInteger(e.id) && typeof e.nome === "string" && COR.test(e.cor)).slice(0, 20).map(e => ({
    id: e.id, nome: e.nome.slice(0, 40), cor: e.cor,
    fixas: (Array.isArray(e.fixas) ? e.fixas : []).filter(f => f && permitida(f.url)).slice(0, 100).map(f => ({
      url: f.url, titulo: String(f.titulo || "").slice(0, 200), favicon: /^https?:\/\//.test(f.favicon || "") ? f.favicon : "" })) }));
  if (!espacos.length) return null;
  return { espacos, espacoAtivo: espacos.some(e => e.id === d.espacoAtivo) ? d.espacoAtivo : espacos[0].id };
}

module.exports = { resolve, permitida, validaAjustes, validaTeclas, limpaEstado, ACOES };
