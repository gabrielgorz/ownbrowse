// Plugins no processo principal: quarentena, revisao pelo humano, instalacao com lock, execucao isolada.
// As regras puras ficam em plugins.js (testadas). Aqui entra o que depende do Electron, do git e do disco.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { WebContentsView, ipcMain, session } = require("electron");
const P = require("./plugins.js");
const S = require("./selos.js");

module.exports = function criaPlugins({ CONFIG, TESTE, resolveUrl, acoes, avisa, mudou, chave = () => null, criaAbaPainel = null, automatico = () => false }) {
  const DIR = path.join(CONFIG, "plugins"), ARQ_LOCK = path.join(CONFIG, "plugins.lock.json"), REMOVIDOS = path.join(DIR, ".removidos");
  let lock = { versao: P.LOCK_VERSAO, plugins: {} };
  const instalados = new Map();    // id -> { manifesto, dir, status, css, arquivos(Map), hash }
  const pendentes = new Map();     // idDaRevisao -> { staging, ... }
  const hosts = new Map();         // id -> { view, timer }
  let proxRev = 1;

  // ------------------------------------------------------------ disco
  // O lock e SELADO com uma chave que fica FORA desta pasta (a pasta de dados do app): o agente de IA escreve aqui e poderia editar um plugin, recalcular o hash e
  // reescrever o lock. Sem o selo valido, nada do lock e aceito: todos os plugins ficam desligados ate a pessoa revisar de novo.
  let lockInvalido = false;
  const leLock = () => {
    lockInvalido = false;
    let cru = null; try { cru = JSON.parse(fs.readFileSync(ARQ_LOCK, "utf8")); } catch { lock = { versao: P.LOCK_VERSAO, plugins: {} }; return; }   // sem arquivo: lock vazio e valido
    lock = P.limpaLock(cru);
    lockInvalido = !S.confere(chave(), lock, cru && cru.selo);
  };
  const salvaLock = () => {
    const k = chave(); if (!S.chaveOk(k)) throw new Error("sem a chave de selo: nao consigo gravar a aprovacao");
    fs.mkdirSync(CONFIG, { recursive: true }); fs.writeFileSync(ARQ_LOCK + ".tmp", JSON.stringify({ ...lock, selo: S.sela(k, lock) }, null, 2)); fs.renameSync(ARQ_LOCK + ".tmp", ARQ_LOCK);   // grava e troca: nunca pela metade
    lockInvalido = false;
  };

  // Lista os arquivos de uma pasta (so regulares; link simbolico, soquete etc. recusam o plugin inteiro). Calcula o hash de cada um.
  function coleta(dir, { pulaGit = false } = {}) {
    const arquivos = new Map(), conteudo = new Map(); let bytes = 0;
    const anda = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (pulaGit && e.name === ".git" && rel === "") continue;
        const abs = path.join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isSymbolicLink()) throw new Error(`o plugin tem um link simbólico (${r}): recusado`);
        if (e.isDirectory()) { anda(abs, r); continue; }
        if (!e.isFile()) throw new Error(`o plugin tem um arquivo que não é comum (${r}): recusado`);
        const buf = fs.readFileSync(abs); bytes += buf.length;
        if (arquivos.size + 1 > P.LIMITE_ARQUIVOS || bytes > P.LIMITE_BYTES) throw new Error("o plugin passa do limite (200 arquivos ou 5 MB): recusado");
        arquivos.set(r, P.hashArquivo(buf)); conteudo.set(r, buf);
      }
    };
    anda(dir, "");
    return { arquivos, conteudo, bytes };
  }
  const hashDe = arquivos => P.hashConteudo([...arquivos].map(([rel, sha256]) => ({ rel, sha256 })));
  const rodaGit = (args, opcoes = {}) => new Promise((ok, falha) => execFile("git", args, { timeout: 60000, maxBuffer: 1 << 20, windowsHide: true, ...opcoes,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: TESTE ? "https:file" : "https", GIT_CONFIG_NOSYSTEM: "1", ...(opcoes.env || {}) } },
    (e, out, err) => e ? falha(new Error(e.code === "ENOENT" ? "o git não está instalado neste computador" : (err || e.message).toString().trim().split("\n").pop())) : ok(out.toString())));

  // ------------------------------------------------------------ carregar o que ja esta instalado (e conferir o hash do que foi aprovado)
  function carregaTodos() {
    leLock(); instalados.clear();
    for (const [id, l] of Object.entries(lock.plugins)) {
      const dir = P.resolveDentro(DIR, id), item = { id, dir, status: "ok", manifesto: null, css: "", arquivos: new Map(), hash: "" };
      instalados.set(id, item);
      try {
        const { arquivos, conteudo } = coleta(dir);
        item.arquivos = arquivos; item.hash = hashDe(arquivos);
        const r = P.validaManifesto(JSON.parse(conteudo.get("plugin.json")?.toString("utf8") || "null"));
        if (r.erro || r.manifesto.id !== id) { item.status = "quebrado"; item.erro = r.erro || "o id do manifesto não bate com a pasta"; continue; }
        item.manifesto = r.manifesto;
        if (lockInvalido) { item.status = "alterado"; item.erro = "o plugins.lock.json foi editado fora do navegador (sem o selo): revise o plugin"; continue; }
        if (item.hash !== l.hash) { item.status = "alterado"; continue; }   // mudou depois da aprovacao: fica DESLIGADO ate a pessoa revisar
        if (r.manifesto.estilo && conteudo.has(r.manifesto.estilo)) item.css = conteudo.get(r.manifesto.estilo).toString("utf8").slice(0, 200000);
      } catch (e) { item.status = fs.existsSync(dir || "") ? "quebrado" : "ausente"; item.erro = e.message; }
    }
  }
  const aprovada = (id, perm) => !!lock.plugins[id]?.aprovadas.includes(perm);
  const ativoOk = id => { const i = instalados.get(id); return !!i && i.status === "ok" && lock.plugins[id]?.ativo !== false; };

  const css = () => [...instalados.values()].filter(i => ativoOk(i.id) && i.css && aprovada(i.id, "interface.estilo")).sort((a, b) => a.id < b.id ? -1 : 1)
    .map(i => `/* plugin: ${i.id} */\n${i.css}`).join("\n");
  const comandos = () => [...instalados.values()].filter(i => ativoOk(i.id) && aprovada(i.id, "comandos") && i.manifesto?.comandos)
    .flatMap(i => i.manifesto.comandos.map(c => ({ plugin: i.id, pluginNome: i.manifesto.nome, id: c.id, titulo: c.titulo })));
  const paineis = () => [...instalados.values()].filter(i => ativoOk(i.id) && aprovada(i.id, "paineis") && i.manifesto?.paineis)
    .flatMap(i => i.manifesto.paineis.map(p => ({ plugin: i.id, pluginNome: i.manifesto.nome, id: p.id, titulo: p.titulo })));
  const painelOk = (id, pid) => ativoOk(id) && aprovada(id, "paineis") && !!instalados.get(id).manifesto?.paineis?.some(p => p.id === pid);   // a aba de um painel so vive enquanto isto for verdade
  let proxPainel = 1;
  // Painel = uma pagina .html DO PROPRIO plugin, numa aba isolada: sandbox, SEM rede (so os arquivos da pasta do plugin e data:), sem preload (nao enxerga o navegador), sem permissoes.
  function abrirPainel(id, pid) {
    if (!criaAbaPainel) throw new Error("painéis indisponíveis aqui");
    if (!painelOk(id, pid)) throw new Error("plugin desativado, alterado ou sem a permissão \"paineis\"");
    const i = instalados.get(id), p = i.manifesto.paineis.find(x => x.id === pid), arq = P.resolveDentro(i.dir, p.arquivo);
    if (!arq || !fs.existsSync(arq)) throw new Error("o arquivo do painel não existe");
    const base = require("node:url").pathToFileURL(i.dir).href.replace(/\/?$/, "/"), part = `plugin-painel-${id}-${proxPainel++}`, ses = session.fromPartition(part);   // sem "persist:": nada fica em disco
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !(d.url.startsWith(base) || /^(data|blob|devtools):/.test(d.url)) }));
    ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false);
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: part } });
    const wc = view.webContents;
    wc.on("will-navigate", e => e.preventDefault()); wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.loadFile(arq);
    criaAbaPainel(view, { titulo: `${i.manifesto.nome}: ${p.titulo}`, plugin: id, painel: pid });   // o nome do plugin vem SEMPRE na frente: um painel nao se passa pelo navegador
  }
  const permissoesDe = lista => lista.map(nome => ({ nome, ...P.PERMISSOES[nome] }));
  const listar = () => [...instalados.values()].map(i => ({ id: i.id, nome: i.manifesto?.nome || i.id, versao: i.manifesto?.versao || lock.plugins[i.id]?.versao || "", descricao: i.manifesto?.descricao || "",
    autor: i.manifesto?.autor || "", ativo: lock.plugins[i.id]?.ativo !== false, status: i.status, erro: i.erro || "", origem: lock.plugins[i.id]?.origem || "", commit: lock.plugins[i.id]?.commit || null,
    permissoes: permissoesDe(lock.plugins[i.id]?.aprovadas || []), comandos: (i.manifesto?.comandos || []).map(c => c.titulo), paineis: (i.manifesto?.paineis || []).map(p => p.titulo), tema: !!i.manifesto?.estilo, pasta: i.dir || "" })).sort((a, b) => a.id < b.id ? -1 : 1);

  // ------------------------------------------------------------ quarentena e revisao
  async function preparar(entrada, { atualizarId = null } = {}) {
    const origem = P.origemValida(entrada, { permitirFile: TESTE });
    if (!origem) throw new Error("origem inválida: use uma pasta do seu computador (caminho completo) ou um endereço https de um repositório git");
    const staging = fs.mkdtempSync(path.join(os.tmpdir(), "navegador-quarentena-"));
    const limpa = () => fs.rmSync(staging, { recursive: true, force: true });
    try {
      let fonte = origem.caminho, commit = null;
      if (origem.tipo === "git") {
        fonte = path.join(staging, "repo");
        const permitido = ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", ...(TESTE ? ["-c", "protocol.file.allow=always"] : [])];
        await rodaGit([...permitido, "clone", "--depth", "1", "--no-tags", "--single-branch", "--template=", "--", origem.url, fonte]);   // "--": a URL nunca vira opcao
        commit = (await rodaGit(["-C", fonte, "rev-parse", "HEAD"])).trim();
        if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("não consegui descobrir o commit baixado");
      } else if (!fs.statSync(fonte, { throwIfNoEntry: false })?.isDirectory()) throw new Error("a pasta não existe");
      const { arquivos, conteudo, bytes } = coleta(fonte, { pulaGit: true });
      if (!conteudo.has("plugin.json")) throw new Error("não achei o plugin.json na raiz");
      if (conteudo.get("plugin.json").length > 20000) throw new Error("plugin.json grande demais");
      let bruto; try { bruto = JSON.parse(conteudo.get("plugin.json").toString("utf8")); } catch (e) { throw new Error("plugin.json não é um JSON válido: " + e.message); }
      const v = P.validaManifesto(bruto); if (v.erro) throw new Error(v.erro);
      const m = v.manifesto;
      for (const f of [m.estilo, m.codigo]) if (f && !conteudo.has(f)) throw new Error(`o manifesto cita ${f}, que não existe no plugin`);
      if (atualizarId && m.id !== atualizarId) throw new Error(`o plugin baixado tem o id "${m.id}", não "${atualizarId}"`);
      const hash = hashDe(arquivos), atual = instalados.get(m.id), aprovado = lock.plugins[m.id];
      let tipo = "novo", diff = null;
      if (atual && aprovado) {
        const antes = { manifesto: atual.manifesto || { versao: aprovado.versao, permissoes: aprovado.aprovadas }, arquivos: new Map(Object.entries(aprovado.arquivos || {})) };
        diff = P.diffPlugin(antes, { manifesto: m, arquivos });
        tipo = hash === aprovado.hash ? "igual" : "atualizacao";
      }
      const id = proxRev++;
      pendentes.set(id, { staging, limpa, conteudo, arquivos, manifesto: m, hash, commit, origem: entrada.trim(), timer: setTimeout(() => descarta(id), 10 * 60000) });
      const js = [...conteudo].filter(([r]) => r.endsWith(".js")).reduce((s, [, b]) => s + b.length, 0);
      const riscoCss = m.estilo ? "o estilo fica por cima da interface" : null;
      return { id, tipo, manifesto: m, avisos: v.avisos, permissoes: permissoesDe(m.permissoes), nivel: P.nivelMaisAlto(m.permissoes), commit, origem: entrada.trim(), arquivos: { n: arquivos.size, bytes, js },
        lista: [...arquivos.keys()].sort().slice(0, 40), diff, riscoCss };
    } catch (e) { limpa(); throw e; }
  }
  function descarta(id) { const p = pendentes.get(id); if (!p) return; clearTimeout(p.timer); p.limpa(); pendentes.delete(id); }

  function instala(id) {   // so depois do "sim" da pessoa
    const p = pendentes.get(id); if (!p) throw new Error("revisão expirada: peça de novo");
    const m = p.manifesto, alvo = P.resolveDentro(DIR, m.id);
    if (!alvo) throw new Error("id inválido");
    fs.mkdirSync(DIR, { recursive: true });
    if (fs.existsSync(alvo)) { fs.mkdirSync(REMOVIDOS, { recursive: true }); fs.renameSync(alvo, path.join(REMOVIDOS, `${m.id}-${Date.now()}`)); }   // a versao antiga vai de lado, nunca e apagada
    fs.mkdirSync(alvo, { recursive: true });
    for (const [rel, buf] of p.conteudo) { const destino = P.resolveDentro(alvo, rel); if (!destino) throw new Error("caminho fora do plugin: " + rel); fs.mkdirSync(path.dirname(destino), { recursive: true }); fs.writeFileSync(destino, buf); }
    if (lockInvalido) for (const [outro, l] of Object.entries(lock.plugins)) if (outro !== m.id) lock.plugins[outro] = { ...l, hash: "0".repeat(64), aprovadas: [], arquivos: {} };   // hash zerado + sem permissoes ja os desliga; o "ativo" que a pessoa escolheu nao e tocado   // aprovar UM plugin nao abencoa os outros de um lock que nao era confiavel
    const antes = lock.plugins[m.id];
    lock.plugins[m.id] = { origem: p.origem, commit: p.commit, versao: m.versao, aprovadas: [...m.permissoes], hash: p.hash, ativo: antes ? antes.ativo !== false : true, instaladoEm: Date.now(), arquivos: Object.fromEntries(p.arquivos) };
    salvaLock(); descarta(id);
    paraHost(m.id); carregaTodos(); mudou();
    return { id: m.id, nome: m.nome, versao: m.versao, comandos: (m.comandos || []).map(c => c.titulo), tema: !!m.estilo, pasta: alvo };   // o que a pessoa precisa saber: o que foi, como usar e onde esta
  }
  // A pessoa revisou o que mudou num plugin que ela mesma editou (ou que foi adulterado): aceita o conteudo ATUAL como o novo aprovado.
  async function revisarAlterado(id) {
    const i = instalados.get(id); if (!i || !i.dir) throw new Error("plugin desconhecido");
    return preparar(i.dir, { atualizarId: id });
  }
  const acao = {
    async remover(id) { if (!lock.plugins[id]) throw new Error("plugin desconhecido"); const dir = P.resolveDentro(DIR, id);
      if (dir && fs.existsSync(dir)) { fs.mkdirSync(REMOVIDOS, { recursive: true }); fs.renameSync(dir, path.join(REMOVIDOS, `${id}-${Date.now()}`)); }   // vai para .removidos: reversivel
      delete lock.plugins[id]; salvaLock(); paraHost(id); carregaTodos(); mudou(); },
    async ativar(id, v) { if (!lock.plugins[id]) throw new Error("plugin desconhecido"); lock.plugins[id].ativo = v; salvaLock(); if (!v) paraHost(id); carregaTodos(); mudou(); },
    async atualizar(id) { const l = lock.plugins[id]; if (!l) throw new Error("plugin desconhecido"); return preparar(l.origem, { atualizarId: id }); },
    async revisar(id) { return revisarAlterado(id); },
  };

  // ------------------------------------------------------------ execucao isolada (so comandos; o codigo so roda quando um comando e usado)
  function paraHost(id) { const h = hosts.get(id); if (!h) return; clearTimeout(h.timer); try { h.view.webContents.close(); } catch { /* ja fechado */ } hosts.delete(id); }
  async function garanteHost(id) {
    const ja = hosts.get(id); if (ja && !ja.view.webContents.isDestroyed()) return ja;
    const i = instalados.get(id), codigo = i.manifesto.codigo;
    const ses = session.fromPartition(`plugin-${id}`);   // sem "persist:": nada fica em disco
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(data|blob|devtools):/.test(d.url) }));   // SEM REDE
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false);
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: `plugin-${id}`, preload: path.join(__dirname, "plugin-preload.js") } });
    const wc = view.webContents;
    wc.on("will-navigate", e => e.preventDefault()); wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("render-process-gone", () => hosts.delete(id));
    const h = { view, timer: null, id };
    hosts.set(id, h);
    await wc.loadURL("about:blank");
    const fonte = fs.readFileSync(P.resolveDentro(i.dir, codigo), "utf8");
    try { await wc.executeJavaScript(fonte); } catch (e) { paraHost(id); throw new Error("o código do plugin falhou ao carregar: " + String(e.message).slice(0, 150)); }
    return h;
  }
  async function executar(id, cmd) {
    if (!ativoOk(id) || !aprovada(id, "comandos")) throw new Error("plugin desativado ou alterado");
    if (!instalados.get(id).manifesto.comandos?.some(c => c.id === cmd)) throw new Error("comando desconhecido");
    const h = await garanteHost(id);
    h.view.webContents.send("plugin-executar", cmd);
    clearTimeout(h.timer); h.timer = setTimeout(() => paraHost(id), 60000);   // ocioso: o contexto e destruido
  }
  const hostDe = sender => { for (const [id, h] of hosts) if (!h.view.webContents.isDestroyed() && h.view.webContents.id === sender.id) return id; return null; };
  const nomeDe = id => instalados.get(id)?.manifesto?.nome || id;
  // Toda chamada do plugin e conferida AQUI contra o que a pessoa aprovou. Negar tambem e avisado: um plugin tentando mais do que pode e informacao para a pessoa.
  ipcMain.handle("plugin-api", async (e, nome, arg) => {
    const id = hostDe(e.sender); if (!id) throw new Error("chamada de fora de um plugin");
    const exige = perm => { if (!ativoOk(id) || !aprovada(id, perm)) { avisa(nomeDe(id), `tentou usar "${perm}", que você não aprovou`); throw new Error(`permissão "${perm}" não aprovada para este plugin`); } };
    if (nome === "mensagem") { exige("comandos"); avisa(nomeDe(id), String(arg ?? "").slice(0, 200)); return true; }
    if (nome === "abas.ativa") { exige("abas.ler"); return acoes.abaAtiva(); }
    if (nome === "abas.abrir") { exige("abas.controlar"); const u = resolveUrl(String(arg ?? "")); if (!u) throw new Error("só endereços http(s)"); acoes.abrir(u); return true; }
    if (nome === "abas.navegar") { exige("abas.controlar"); const u = resolveUrl(String(arg ?? "")); if (!u) throw new Error("só endereços http(s)"); acoes.navegar(u); return true; }
    throw new Error("chamada desconhecida");
  });
  ipcMain.on("plugin-erro", (e, msg) => { const id = hostDe(e.sender); if (id) avisa(nomeDe(id), "erro: " + String(msg).slice(0, 150)); });

  // ------------------------------------------------------------ interface (IPC com a barra de comandos e o painel de revisao)
  const tenta = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, erro: e.message }; } };
  // Aprovacao AUTOMATICA (padrao; a pessoa liga "Pedir minha aprovacao" na engrenagem): instalar/atualizar vale sem a tela de revisao. Continua sendo uma ACAO da pessoa:
  // o agente nunca instala nada, e `plugins/` so recebe o que a pessoa mandou instalar.
  const revisaoOuInstala = async rev => automatico() ? { instalado: instala(rev.id), automatico: true } : { revisao: rev };
  ipcMain.handle("plugin-instalar", tenta(async (_e, origem) => revisaoOuInstala(await preparar(String(origem ?? "")))));
  ipcMain.handle("plugin-decidir", tenta(async (_e, id, aceitar) => { if (aceitar === true) return instala(Number(id)); descarta(Number(id)); return {}; }));
  ipcMain.handle("plugin-listar", () => listar());
  ipcMain.handle("plugin-comandos", () => comandos());
  ipcMain.handle("plugin-paineis", () => paineis());
  ipcMain.handle("plugin-abrir-painel", tenta(async (_e, id, pid) => { abrirPainel(String(id), String(pid)); return {}; }));
  ipcMain.handle("plugin-acao", tenta(async (_e, id, nome, valor) => {
    if (typeof id !== "string" || !P.limpaLock({ plugins: { [id]: { hash: "0".repeat(64) } } }).plugins[id]) throw new Error("id inválido");
    if (nome === "remover") return void await acao.remover(id);
    if (nome === "ativar" || nome === "desativar") return void await acao.ativar(id, nome === "ativar");
    if (nome === "atualizar") return revisaoOuInstala(await acao.atualizar(id));
    if (nome === "revisar") return revisaoOuInstala(await acao.revisar(id));
    throw new Error("ação desconhecida");
  }));
  ipcMain.handle("plugin-executar-comando", tenta(async (_e, id, cmd) => { await executar(String(id), String(cmd)); return {}; }));

  // Modo automatico: um plugin editado depois de instalado (por voce ou pelo agente) volta a valer sozinho, com o conteudo atual. Com a trava ligada continua desligado ate a revisao.
  async function reaprova() {
    if (!automatico()) return;
    for (const [id, i] of [...instalados]) if (i.status === "alterado") { try { instala((await revisarAlterado(id)).id); } catch { /* fica desligado: o motivo aparece na lista */ } }
  }
  const limpaTudo = () => { for (const id of [...hosts.keys()]) paraHost(id); for (const id of [...pendentes.keys()]) descarta(id); };
  return { carregaTodos, reaprova, css, comandos, paineis, painelOk, abrirPainel, listar, preparar, instala, descarta, acao, executar, limpaTudo, instalados, get lock() { return lock; }, paraHost, DIR, ARQ_LOCK, REMOVIDOS };
};
