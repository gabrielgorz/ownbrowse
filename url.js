// Funcoes puras (testadas com `npm test`). Nada aqui toca o Electron.
const SEGURO = new Set(["http:", "https:"]);
const TECLA_EMERGENCIA = "Control+Alt+Shift+Escape";   // reservada: nenhuma config a remapeia (repoe o padrao)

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
// Fonte unica das acoes de tecla: o validador, o menu e o guia do agente leem daqui (o autoteste confere que main.js implementa todas).
const ACOES_DESC = {
  "nova-aba": "abre uma aba em branco (vai para o endereço de início)",
  "paleta-nova-aba": "abre a barra de comandos para abrir algo numa aba nova",
  "paleta-endereco": "abre a barra de comandos para ir a um endereço na aba atual",
  "foco-endereco": "o mesmo que paleta-endereco (nome antigo)",
  "fechar-aba": "fecha a aba atual (uma aba fixa só dorme)",
  "marcar-pagina": "marca ou desmarca a página atual nos marcadores (aparecem na barra de comandos)",
  "gerenciar-plugins": "abre a lista de plugins instalados (ativar, desativar, atualizar, remover, revisar)",
  "instalar-plugin": "abre a barra de comandos para instalar um plugin (pasta local ou https de git); a instalação sempre passa pela sua revisão",
  "importar-dados": "abre a importação de favoritos e histórico de outro navegador (Chrome, Edge, Brave, Firefox, Arc); lê uma CÓPIA, mostra o que achou e só importa depois do seu OK",
  "pedir-ao-agente": "abre a barra de comandos para descrever uma mudança no navegador; o seu agente de IA a faz (com foto antes e botão de desfazer)",
  "configuracoes": "abre as configurações de segurança (a engrenagem): por padrão plugins, boosts e terminais propostos valem sem tela de aprovação; ali a pessoa liga \"Pedir minha aprovação\"",
  "notas": "abre as notas: digite um texto e Enter para salvar uma nota (privada, só neste computador); a lista abaixo abre e remove as que já existem",
  "abas-arquivadas": "abre o arquivo: abas soltas que ficaram paradas (ajustes.arquivar_apos_horas) e saíram da barra lateral; escolha uma para reabrir",
  "boosts": "abre os Boosts: estilos (CSS) por site que o agente propõe em boosts.json; só valem depois de você revisar e aprovar",
  "novo-terminal": "abre a lista de terminais (o shell do sistema, o Claude Code e os propostos em terminais.json); um terminal só abre depois de você aprovar o comando exato",
  "fixar-aba": "fixa ou desafixa a aba atual (fixas viram favoritos e persistem)",
  "dividir-tela": "divide a tela: a aba atual e outra lado a lado (abre a barra de comandos para escolher a outra)",
  "sair-divisao": "volta a mostrar uma página só",
  "buscar-na-pagina": "abre a busca dentro da página atual (Enter vai ao próximo resultado, Shift+Enter ao anterior, Esc fecha)",
  "espaco-proximo": "vai para o próximo espaço",
  "aba-proxima": "próxima aba do espaço", "aba-anterior": "aba anterior do espaço",
  "recarregar": "recarrega a página", "voltar": "volta na história da aba", "avancar": "avança na história da aba",
  "inspecionar-interface": "abre as ferramentas de desenvolvedor da INTERFACE do navegador (não de um site)",
};
const ACOES = Object.keys(ACOES_DESC);
// Campos de ajustes.json: tambem fonte unica (validador, guia e JSON Schema). O autoteste confere que o validador aceita o padrao.
const CAMPOS_AJUSTES = {
  abas: { tipo: "string", valores: ["arc", "topo"], padrao: "arc", desc: '"arc" = barra lateral com favoritos e espaços; "topo" = clássico, endereço e abas no alto' },
  tema: { tipo: "string", valores: ["escuro", "claro", "sistema"], padrao: "escuro", desc: '"sistema" segue o claro/escuro do computador; vale também para os sites (prefers-color-scheme)' },
  busca: { tipo: "string", padrao: "https://duckduckgo.com/?q=%s", desc: "URL http(s) de busca; %s vira o que foi digitado" },
  inicio: { tipo: "string", padrao: "https://duckduckgo.com", desc: "URL http(s) que a aba nova abre" },
  dormir_apos_min: { tipo: "number", min: 0, max: 10080, padrao: 30, desc: "minutos parada até a aba dormir e liberar memória; 0 desliga" },
  arquivar_apos_horas: { tipo: "number", min: 0, max: 8760, padrao: 0, desc: "horas parada até uma aba solta (não fixa) ir para o arquivo, de onde dá para reabrir; 0 desliga (padrão). Nada é apagado" },
  historico: { tipo: "boolean", padrao: true, desc: "guardar o histórico de páginas neste computador (nunca sai daqui); false para de registrar (o que já existe fica até você limpar)" },
  barra_de_titulo: { tipo: "string", valores: ["nativa", "propria"], padrao: "nativa", desc: 'Windows e Linux: "nativa" = barra do sistema (padrão); "propria" = os botões da janela ficam sobre a interface, como no Mac. **Ainda não foi testada nesses sistemas.** Vale ao reiniciar; no macOS é sempre integrada' },
  sessao_por_espaco: { tipo: "boolean", padrao: true, desc: "cada espaço tem cookies e logins próprios (como perfis separados); false = todos os espaços compartilham a mesma sessão" },
};
function validaAjustes(a) {
  if (!a || typeof a !== "object") return "ajustes.json precisa ser um objeto";
  if (!CAMPOS_AJUSTES.abas.valores.includes(a.abas)) return 'ajustes.abas precisa ser "arc" ou "topo"';
  if (typeof a.busca !== "string" || !a.busca.includes("%s") || !permitida(a.busca.replace("%s", "x"))) return "ajustes.busca precisa ser uma URL http(s) com %s";
  if (!permitida(a.inicio)) return "ajustes.inicio precisa ser uma URL http(s)";
  if (a.tema !== undefined && !CAMPOS_AJUSTES.tema.valores.includes(a.tema)) return 'ajustes.tema precisa ser "escuro", "claro" ou "sistema"';
  if (a.barra_de_titulo !== undefined && !CAMPOS_AJUSTES.barra_de_titulo.valores.includes(a.barra_de_titulo)) return 'ajustes.barra_de_titulo precisa ser "nativa" ou "propria"';
  if (a.historico !== undefined && typeof a.historico !== "boolean") return "ajustes.historico precisa ser true ou false";
  if (a.sessao_por_espaco !== undefined && typeof a.sessao_por_espaco !== "boolean") return "ajustes.sessao_por_espaco precisa ser true ou false";
  if (a.arquivar_apos_horas !== undefined && !(typeof a.arquivar_apos_horas === "number" && a.arquivar_apos_horas >= 0 && a.arquivar_apos_horas <= 8760)) return "ajustes.arquivar_apos_horas precisa ser um numero de horas entre 0 e 8760";
  if (a.dormir_apos_min !== undefined && !(typeof a.dormir_apos_min === "number" && a.dormir_apos_min >= 0 && a.dormir_apos_min <= 10080)) return "ajustes.dormir_apos_min precisa ser um numero de minutos entre 0 (desligado) e 10080";
  return null;
}
function validaTeclas(t) {
  if (!t || typeof t !== "object" || Array.isArray(t)) return "teclas.json precisa ser um objeto { tecla: acao }";
  for (const [k, v] of Object.entries(t)) {
    if (k.toLowerCase().replace(/\s/g, "") === TECLA_EMERGENCIA.toLowerCase()) return `${k} é a tecla de emergência e não pode ser remapeada`;
    if (!ACOES.includes(v)) return `acao desconhecida em "${k}": ${v} (use: ${ACOES.join(", ")})`;
    if (!/^(CommandOrControl|CmdOrCtrl|Ctrl|Control|Alt|Shift|Cmd|Command|Super)(\+(CommandOrControl|CmdOrCtrl|Ctrl|Control|Alt|Shift|Cmd|Command|Super))*\+[\w`\[\]\;',./=-]+$/i.test(k)) return `tecla invalida: ${k}`;
  }
  return null;
}

// Estado que sobrevive ao fechar o navegador (espacos e abas fixas). Le de um arquivo que pode ter sido editado/corrompido: limpa tudo.
const COR = /^#[0-9a-f]{6}$/i;
const ESTADO_VERSAO = 1;   // suba ao mudar o formato de estado.json e escreva a migracao em limpaEstado
// Arquivo gravado por uma versao MAIS NOVA do app: nao leia nem sobrescreva (o main o guarda de lado e comeca vazio).
const estadoFuturo = d => !!d && Number.isInteger(d.versao) && d.versao > ESTADO_VERSAO;
function limpaEstado(d) {
  if (!d || !Array.isArray(d.espacos) || estadoFuturo(d) || (d.versao !== undefined && !Number.isInteger(d.versao))) return null;   // sem "versao" = formato 1 (anterior ao campo)
  const espacos = d.espacos.filter(e => e && Number.isInteger(e.id) && typeof e.nome === "string" && COR.test(e.cor)).slice(0, 20).map(e => ({
    id: e.id, nome: e.nome.slice(0, 40), cor: e.cor,
    fixas: (Array.isArray(e.fixas) ? e.fixas : []).filter(f => f && permitida(f.url)).slice(0, 100).map(f => ({
      url: f.url, titulo: String(f.titulo || "").slice(0, 200), favicon: /^https?:\/\//.test(f.favicon || "") ? f.favicon : "" })) }));
  if (!espacos.length) return null;
  return { versao: ESTADO_VERSAO, espacos, espacoAtivo: espacos.some(e => e.id === d.espacoAtivo) ? d.espacoAtivo : espacos[0].id };
}

// Confere os tres arquivos de uma pasta de config SEM abrir janela (o app usa o mesmo para `--check`). Devolve a lista de erros.
const fs = require("node:fs"), path = require("node:path");
function checaConfig(dir) {
  const erros = [];
  const le = (n, f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")); } catch (e) { erros.push(`${n}: ${e.code === "ENOENT" ? "arquivo não existe" : e.message}`); return undefined; } };
  const a = le("ajustes.json"), t = le("teclas.json");
  if (a !== undefined) { const e = validaAjustes(a); if (e) erros.push(`ajustes.json: ${e}`); }
  if (t !== undefined) { const e = validaTeclas(t); if (e) erros.push(`teclas.json: ${e}`); }
  if (!fs.existsSync(path.join(dir, "estilo.css"))) erros.push("estilo.css: arquivo não existe");
  return erros;
}
module.exports = { resolve, permitida, validaAjustes, validaTeclas, limpaEstado, estadoFuturo, ESTADO_VERSAO, checaConfig, ACOES, ACOES_DESC, CAMPOS_AJUSTES, TECLA_EMERGENCIA };
