// Terminal embutido: perfis aprovados, pty, e a aba. As regras puras (validar, comparar, montar o comando) ficam em terminais.js (testadas).
// SEGURANCA: o que aparece em terminais.json e so uma PROPOSTA (o agente de IA escreve la). Nada roda sem a pessoa aprovar o comando exato,
// e a aprovacao e SELADA com uma chave guardada fora da pasta de configuracao. Sites e plugins nao tem como abrir terminal: so a interface, por acao da pessoa.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { WebContentsView, ipcMain, session } = require("electron");
const TM = require("./terminais.js");
const S = require("./selos.js");
const PTY = require("./ptyboot.js");

const MAX_BUFFER = 200 * 1024, MAX_ENTRADA = 64 * 1024;

module.exports = function criaTerminais({ CONFIG, DADOS, TESTE, chave, criaAba, avisa, automatico = () => false }) {
  const ARQ_APROVADOS = path.join(DADOS, "terminais-aprovados.json"), ARQ_PROPOSTAS = path.join(CONFIG, "terminais.json");
  const sessoes = new Map();   // id do webContents -> sessao
  const pendentes = new Map(); let proxPend = 1, proxTerm = 1;
  const executavel = a => { try { const st = fs.statSync(a); return st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0); } catch { return false; } };

  // ------------------------------------------------------------ achar o programa (EM TESTE so caminho completo: nunca o claude nem o shell de verdade da pessoa)
  function resolvePrograma(nome) {
    if (path.isAbsolute(nome)) return executavel(nome) ? nome : null;
    if (TESTE) return null;
    for (const dir of (process.env.PATH || "").split(path.delimiter)) { const c = path.join(dir, nome + (process.platform === "win32" ? ".exe" : "")); if (dir && executavel(c)) return c; }
    if (process.platform !== "win32") {   // um app aberto pelo Finder nao tem o PATH do terminal (nvm, npm global)
      try { const r = execFileSync(process.env.SHELL || "/bin/zsh", ["-lic", `command -v ${nome.replace(/[^A-Za-z0-9_.-]/g, "")}`], { timeout: 6000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").pop();
        if (path.isAbsolute(r) && executavel(r)) return r; } catch { /* nao achou */ }
    }
    return null;
  }
  const shellDoSistema = () => TESTE ? (process.env.NAVEGADOR_SHELL_TESTE || "/bin/sh") : TM.shellDoSistema({ plataforma: process.platform, env: process.env, existe: executavel });

  // ------------------------------------------------------------ propostas (terminais.json) e aprovados (selados, fora da pasta de config)
  function propostas() {
    let json; try { json = JSON.parse(fs.readFileSync(ARQ_PROPOSTAS, "utf8")); } catch (e) { json = e.code === "ENOENT" ? undefined : "invalido"; }
    const lidas = TM.limpaPropostas(json);
    const integ = TM.integrados({ shell: shellDoSistema(), temClaude: !TESTE && !!resolvePrograma("claude") }).map(p => ({ ...p, origem: "integrado", chave: `integrado:${p.nome}` }));
    return { itens: [...integ, ...lidas.validos.map(p => ({ ...p, origem: "terminais.json", chave: `arquivo:${p.nome}` }))], recusados: lidas.recusados };
  }
  const corpo = perfis => ({ versao: 1, perfis });
  function leAprovados() {
    try {
      const r = JSON.parse(fs.readFileSync(ARQ_APROVADOS, "utf8"));
      if (!Array.isArray(r.perfis) || !S.confere(chave(), corpo(r.perfis), r.selo)) return [];   // editado fora do navegador: nada vale
      return r.perfis;
    } catch { return []; }
  }
  function salvaAprovados(perfis) {
    const k = chave(); if (!S.chaveOk(k)) throw new Error("sem a chave de selo");
    fs.mkdirSync(DADOS, { recursive: true }); fs.writeFileSync(ARQ_APROVADOS + ".tmp", JSON.stringify({ ...corpo(perfis), selo: S.sela(k, corpo(perfis)) }, null, 2)); fs.renameSync(ARQ_APROVADOS + ".tmp", ARQ_APROVADOS);
  }
  function lista() {   // o que a interface mostra: cada terminal, e se esta aprovado
    const ap = leAprovados(), { itens, recusados } = propostas();
    return { automatico: automatico(), itens: itens.map(p => { const e = TM.estadoDaProposta(ap, p); return { chave: p.chave, nome: p.nome, origem: p.origem, estado: e.estado, perfilId: e.perfil?.id || null, ehShell: !!p.ehShell, abertos: [...sessoes.values()].filter(s => s.perfilId === e.perfil?.id).length }; }), recusados };
  }

  // ------------------------------------------------------------ aprovar o comando EXATO
  function preparar(chaveItem) {
    const p = propostas().itens.find(x => x.chave === chaveItem); if (!p) throw new Error("terminal desconhecido");
    const programa = p.ehShell ? p.comando : resolvePrograma(p.comando);
    if (!programa) throw new Error(`não achei o programa «${p.comando}» neste computador${TESTE ? " (em teste só vale caminho completo)" : ""}`);
    const id = proxPend++; pendentes.set(id, { p, programa });
    const cwd = TM.expandeCwd(p.cwd, os.homedir());
    return { id, nome: p.nome, programa, args: p.args, cwd, origem: p.origem, comando: [programa, ...p.args].join(" "), viaShellDeLogin: process.platform !== "win32" && !p.ehShell };
  }
  function aprovar(id) {
    const pend = pendentes.get(id); pendentes.delete(id); if (!pend) throw new Error("a aprovação expirou: peça de novo");
    const { p, programa } = pend, agora = p.ehShell ? p.comando : resolvePrograma(p.comando);
    if (agora !== programa) throw new Error("o programa mudou de lugar desde que você leu: peça de novo");
    const real = { comando: programa, args: p.args, cwd: p.cwd };
    const perfil = { id: TM.idDe(real), nome: p.nome, ...real, proposto: { comando: p.comando, args: p.args, cwd: p.cwd }, ehShell: !!p.ehShell, aprovadoEm: Date.now() };
    salvaAprovados([...leAprovados().filter(a => a.nome.toLowerCase() !== p.nome.toLowerCase()), perfil]);   // aprovar de novo o mesmo nome substitui o antigo
    return perfil.id;
  }
  function revogar(perfilId) { const ap = leAprovados(); if (ap.some(a => a.id === perfilId)) salvaAprovados(ap.filter(a => a.id !== perfilId)); }

  // ------------------------------------------------------------ abrir: so um perfil APROVADO (por id), nunca um comando vindo da interface
  function abrir(perfilId) {
    const perfil = leAprovados().find(a => a.id === perfilId); if (!perfil) throw new Error("terminal não aprovado: aprove o comando antes");
    if (sessoes.size >= TM.MAX_ABERTOS) throw new Error(`já há ${TM.MAX_ABERTOS} terminais abertos: feche algum`);
    if (!executavel(perfil.comando)) throw new Error("o programa aprovado não existe mais: aprove de novo");
    const pty = PTY.carrega(), home = os.homedir();
    let cwd = TM.expandeCwd(perfil.cwd, home); try { if (!fs.statSync(cwd).isDirectory()) cwd = home; } catch { cwd = home; }
    const ini = TM.comoIniciar({ plataforma: process.platform, shell: shellDoSistema(), programa: perfil.comando, args: perfil.args, ehShell: perfil.ehShell });
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ELECTRON_|NAVEGADOR_)/.test(k)));   // nada do ambiente do app vaza para o programa
    const proc = pty.spawn(ini.arquivo, ini.args, { name: "xterm-256color", cols: 100, rows: 30, cwd, env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Navegador" } });
    // A pagina do terminal: isolada, sem rede, com o preload proprio. Nao e uma pagina de site e nunca navega.
    const part = `terminal-${proxTerm++}`, ses = session.fromPartition(part);
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|data|devtools):/.test(d.url) })); ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.setPermissionCheckHandler(() => false);
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, partition: part, preload: path.join(__dirname, "terminal-preload.js") } });
    const wc = view.webContents, s = { id: wc.id, perfilId: perfil.id, nome: perfil.nome, pty: proc, wc, buffer: "", pronto: false, saiu: null, pendente: "", timer: null, pid: proc.pid };
    sessoes.set(wc.id, s);
    wc.on("will-navigate", e => e.preventDefault()); wc.setWindowOpenHandler(() => ({ action: "deny" }));
    const envia = () => { s.timer = null; if (s.pendente && !wc.isDestroyed()) { wc.send("terminal-dados", s.pendente); } s.pendente = ""; };
    proc.onData(d => { if (!s.pronto) { s.buffer = (s.buffer + d).slice(-MAX_BUFFER); return; } s.pendente += d; if (!s.timer) s.timer = setTimeout(envia, 8); });   // agrupa a saida (8 ms) para nao afogar a tela
    proc.onExit(({ exitCode }) => { s.saiu = exitCode ?? 0; if (s.timer) { clearTimeout(s.timer); envia(); } if (!wc.isDestroyed()) wc.send("terminal-saiu", s.saiu); s.fim?.(); });
    wc.loadFile(path.join(__dirname, "terminal", "terminal.html"));
    const aba = criaAba(view, { titulo: perfil.nome, termId: wc.id });
    return { aba, nome: perfil.nome };
  }
  // Modo automatico (padrao): escolher um terminal da lista abre sem a tela de revisao. Continua sendo um clique da pessoa; o registro do que rodou fica selado como sempre.
  function abrirDireto(chaveItem) {
    if (!automatico()) throw new Error("com a trava ligada, revise e aprove o comando antes");
    const rev = preparar(chaveItem); return abrir(aprovar(rev.id));
  }
  const sessaoDe = e => sessoes.get(e.sender.id);

  // ------------------------------------------------------------ encerrar: matar e ESPERAR terminar (encerrar o app com um pty vivo derruba o processo)
  function encerra(wcId) {
    const s = sessoes.get(wcId); if (!s) return Promise.resolve();
    sessoes.delete(wcId);
    return new Promise(ok => {
      if (s.saiu !== null) return ok();
      const fim = () => { clearTimeout(t1); clearTimeout(t2); ok(); }; s.fim = fim;
      try { s.pty.kill(); } catch { return ok(); }
      const t1 = setTimeout(() => { try { s.pty.kill("SIGKILL"); } catch { /* ja saiu */ } }, 2500), t2 = setTimeout(ok, 5000);
    });
  }
  const encerraTudo = () => Promise.all([...sessoes.keys()].map(encerra));
  const vivo = wcId => { const s = sessoes.get(wcId); return !!s && s.saiu === null; };

  // ------------------------------------------------------------ IPC da PAGINA do terminal (so a propria sessao) e da INTERFACE (so a pessoa)
  ipcMain.handle("terminal-pronto", e => { const s = sessaoDe(e); if (!s) return { titulo: "", buffer: "", saiu: null }; const b = s.buffer; s.buffer = ""; s.pronto = true; return { titulo: s.nome, buffer: b, saiu: s.saiu }; });
  ipcMain.on("terminal-entrada", (e, dados) => { const s = sessaoDe(e); if (s && s.saiu === null && typeof dados === "string" && dados.length <= MAX_ENTRADA) { try { s.pty.write(dados); } catch { /* ja saiu */ } } });
  ipcMain.on("terminal-tamanho", (e, c, l) => { const s = sessaoDe(e); if (s && s.saiu === null && Number.isInteger(c) && Number.isInteger(l) && c >= 2 && c <= 500 && l >= 1 && l <= 300) { try { s.pty.resize(c, l); } catch { /* ja saiu */ } } });
  const tenta = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, erro: e.message }; } };
  ipcMain.handle("terminal-lista", () => lista());
  ipcMain.handle("terminal-preparar", tenta(async (_e, chaveItem) => ({ revisao: preparar(String(chaveItem)) })));
  ipcMain.handle("terminal-aprovar", tenta(async (_e, id) => ({ perfilId: aprovar(Number(id)) })));
  ipcMain.handle("terminal-abrir-direto", tenta(async (_e, chaveItem) => { abrirDireto(String(chaveItem)); return {}; }));
  ipcMain.handle("terminal-abrir", tenta(async (_e, perfilId) => { abrir(String(perfilId)); return {}; }));
  ipcMain.handle("terminal-revogar", tenta(async (_e, perfilId) => { revogar(String(perfilId)); return {}; }));
  return { lista, preparar, aprovar, abrir, revogar, encerra, encerraTudo, vivo, sessoes, leAprovados, ARQ_APROVADOS, ARQ_PROPOSTAS };
};
