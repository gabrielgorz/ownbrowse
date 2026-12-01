// Pedir uma mudanca ao agente de IA: aprovar o comando, tirar a foto, executar, comparar e desfazer.
// As regras puras (prompt, comando, diff) ficam em agente.js (testadas). Aqui entra o que depende do disco e de processos.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { ipcMain } = require("electron");
const A = require("./agente.js");
const S = require("./selos.js");

const MAX_ARQUIVOS = 5000, MAX_BYTES = 50 * 1024 * 1024, TEMPO_MAXIMO_MS = 5 * 60 * 1000, MAX_SAIDA = 200 * 1024, GUARDAR = 20;

module.exports = function criaAgente({ CONFIG, DADOS, TESTE, chave }) {
  const ARQ_APROVACAO = path.join(DADOS, "agente.json"), DIR_MUDANCAS = path.join(DADOS, "mudancas");   // FORA da pasta de config, onde o agente escreve
  const pendentes = new Map(); let proxPend = 1, rodando = null;

  // ------------------------------------------------------------ achar o agente
  function executavel(arq) { try { const st = fs.statSync(arq); return st.isFile() && (process.platform === "win32" || (st.mode & 0o111) !== 0); } catch { return false; } }
  function achaClaude() {
    if (TESTE) return process.env.NAVEGADOR_AGENTE_FALSO ? { agente: "falso", caminho: process.env.NAVEGADOR_AGENTE_FALSO } : null;   // em teste so o agente de mentira
    const nomes = process.platform === "win32" ? ["claude.exe"] : ["claude"];   // .cmd/.bat exigiriam um shell: recusado de proposito
    for (const dir of (process.env.PATH || "").split(path.delimiter)) for (const n of nomes) { const c = path.join(dir, n); if (dir && executavel(c)) return { agente: "claude", caminho: c }; }
    if (process.platform !== "win32") {   // um app aberto pelo Finder nao herda o PATH do terminal (nvm, npm global): pergunta ao shell de login
      try { const saida = execFileSync(process.env.SHELL || "/bin/zsh", ["-lic", "command -v claude"], { timeout: 6000, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").pop();
        if (path.isAbsolute(saida) && executavel(saida)) return { agente: "claude", caminho: saida }; } catch { /* sem login shell ou sem claude */ }
    }
    return null;
  }
  // O que sera executado: o programa e os argumentos. O agente de mentira (so em teste) roda como script Node dentro do proprio Electron.
  const comoRodar = ap => ap.agente === "falso" ? { cmd: process.execPath, args: [ap.caminho], env: { ELECTRON_RUN_AS_NODE: "1" } } : { cmd: ap.caminho, args: A.argvClaude(), env: {} };
  const visivel = ap => ap.agente === "falso" ? `${process.execPath} ${ap.caminho}   (agente de teste)` : A.comandoVisivel(ap.caminho);

  // ------------------------------------------------------------ aprovacao (selada: o agente nao consegue forjar)
  const corpoAprov = a => ({ versao: 1, agente: a.agente, caminho: a.caminho, argv: a.agente === "falso" ? [] : A.argvClaude() });
  function leAprovacao() {
    try {
      const r = JSON.parse(fs.readFileSync(ARQ_APROVACAO, "utf8"));
      if (!r || typeof r.caminho !== "string" || !["claude", "falso"].includes(r.agente)) return null;
      if (!S.confere(chave(), corpoAprov(r), r.selo)) return null;                        // editado fora do navegador, ou o comando mudou (argv)
      if (!executavel(r.caminho) && r.agente !== "falso") return null;
      if (r.agente === "falso" && !TESTE) return null;
      return r;
    } catch { return null; }
  }
  function estado() {
    const ap = leAprovacao(); if (ap) return { aprovado: true, agente: ap.agente === "claude" ? "Claude Code" : "agente de teste", comando: visivel(ap) };
    const ach = achaClaude(); return { aprovado: false, disponivel: !!ach, agente: ach ? (ach.agente === "claude" ? "Claude Code" : "agente de teste") : null };
  }
  function preparar() {
    const ach = achaClaude(); if (!ach) throw new Error("não achei o Claude Code neste computador (comando `claude`). Instale-o e entre na sua conta; depois tente de novo");
    if (/\.(cmd|bat)$/i.test(ach.caminho)) throw new Error("esse programa precisa de um shell para rodar; use o claude.exe");
    const id = proxPend++; pendentes.set(id, ach);
    return { id, agente: ach.agente === "claude" ? "Claude Code" : "agente de teste", comando: visivel(ach), pasta: CONFIG };
  }
  function aprovar(id) {
    const p = pendentes.get(id); pendentes.delete(id); if (!p) throw new Error("a aprovação expirou: peça de novo");
    const agora = achaClaude(); if (!agora || agora.caminho !== p.caminho) throw new Error("o programa mudou de lugar desde que você leu: peça de novo");   // sem corrida entre ler e aprovar
    const corpo = corpoAprov(p), k = chave(); if (!S.chaveOk(k)) throw new Error("sem a chave de selo");
    fs.mkdirSync(DADOS, { recursive: true }); fs.writeFileSync(ARQ_APROVACAO, JSON.stringify({ ...corpo, aprovadoEm: Date.now(), selo: S.sela(k, corpo) }, null, 2));
  }

  // ------------------------------------------------------------ foto da camada do usuario (arquivos + hash), guardada FORA da pasta de config
  function fotografa() {
    const lista = {}; let n = 0, bytes = 0;
    const anda = (abs) => {
      let st; try { st = fs.lstatSync(abs); } catch { return; }
      if (st.isSymbolicLink()) return;                                                   // link simbolico: nem segue nem guarda
      if (st.isDirectory()) { for (const e of fs.readdirSync(abs)) if (!A.IGNORAR.includes(e)) anda(path.join(abs, e)); return; }
      if (!st.isFile()) return;
      if (++n > MAX_ARQUIVOS || (bytes += st.size) > MAX_BYTES) throw new Error("a sua pasta de personalização é grande demais para o desfazer (mais de 5000 arquivos ou 50 MB)");
      const rel = A.relSeguro(CONFIG, abs); if (rel) lista[rel] = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
    };
    for (const nome of A.CAMADA_USUARIO) anda(path.join(CONFIG, nome));
    return lista;
  }
  function copiaFoto(lista, destino) {
    for (const rel of Object.keys(lista)) { const de = path.join(CONFIG, rel), para = path.join(destino, rel); fs.mkdirSync(path.dirname(para), { recursive: true }); fs.copyFileSync(de, para); }
  }
  function poda() {
    try { const ids = fs.readdirSync(DIR_MUDANCAS).filter(n => /^\d+$/.test(n)).sort(); for (const velho of ids.slice(0, Math.max(0, ids.length - GUARDAR))) fs.rmSync(path.join(DIR_MUDANCAS, velho), { recursive: true, force: true }); } catch { /* nada a podar */ }
  }

  // ------------------------------------------------------------ pedir
  async function pedir(texto) {
    if (rodando) throw new Error("já existe um pedido em andamento: espere ou cancele");
    const v = A.validaPedido(texto); if (v.erro) throw new Error(v.erro);
    const ap = leAprovacao(); if (!ap) return { precisaAprovar: true };
    fs.mkdirSync(CONFIG, { recursive: true });
    const id = String(Date.now()), dir = path.join(DIR_MUDANCAS, id), antes = fotografa();
    fs.mkdirSync(path.join(dir, "antes"), { recursive: true }); copiaFoto(antes, path.join(dir, "antes"));
    const r = comoRodar(ap), estadoRun = { cancelado: false, estourou: false, proc: null }; rodando = estadoRun;
    try {
      const saida = await new Promise((ok, falha) => {
        const proc = spawn(r.cmd, r.args, { cwd: CONFIG, env: { ...process.env, ...r.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true }); estadoRun.proc = proc;
        let out = "", err = "";
        const acumula = (alvo, d) => (alvo + d.toString("utf8")).slice(-MAX_SAIDA);
        proc.stdout.on("data", d => { out = acumula(out, d); }); proc.stderr.on("data", d => { err = acumula(err, d); });
        const relogio = setTimeout(() => { estadoRun.estourou = true; mata(proc); }, TEMPO_MAXIMO_MS);
        proc.on("error", e => { clearTimeout(relogio); falha(new Error(`não consegui iniciar o agente: ${e.message}`)); });
        proc.on("close", codigo => { clearTimeout(relogio); ok({ out, err, codigo }); });
        proc.stdin.on("error", () => { /* o agente fechou a entrada antes de ler tudo */ });
        proc.stdin.end(A.montaPrompt(v.pedido));                                       // o pedido vai pela entrada padrao, nunca como argumento
      });
      const depois = fotografa(), diff = A.diffFotos(antes, depois);
      fs.mkdirSync(path.join(dir, "depois"), { recursive: true }); copiaFoto(depois, path.join(dir, "depois"));
      const mudou = A.mudou(diff), falhou = saida.codigo !== 0 || estadoRun.estourou || estadoRun.cancelado;
      const resultado = { id, pedido: v.pedido, quando: Date.now(), codigo: saida.codigo, cancelado: estadoRun.cancelado, estourou: estadoRun.estourou, diff, desfeito: false };
      fs.writeFileSync(path.join(dir, "resultado.json"), JSON.stringify(resultado, null, 2)); poda();
      const motivo = estadoRun.cancelado ? "cancelado" : estadoRun.estourou ? "passou de 5 minutos e foi interrompido" : saida.codigo !== 0 ? (saida.err.trim().split("\n").pop() || `o agente terminou com erro (${saida.codigo})`) : null;
      return { id, ok: !falhou || mudou, falhou, motivo, saida: saida.out.trim().slice(0, 4000), diff, plugins: A.pluginsNovos(diff).map(pid => ({ id: pid, caminho: path.join(CONFIG, "meus-plugins", pid) })), podeDesfazer: mudou };
    } finally { rodando = null; }
  }
  function mata(proc) { try { proc.kill("SIGTERM"); } catch { /* ja saiu */ } setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* ja saiu */ } }, 3000); }
  function cancelar() { if (!rodando?.proc) return false; rodando.cancelado = true; mata(rodando.proc); return true; }

  // ------------------------------------------------------------ desfazer: volta a camada do usuario ao que era ANTES, sem apagar nada (o que sobra vai para uma pasta ao lado)
  function desfazer(id) {
    if (typeof id !== "string" || !/^\d{10,16}$/.test(id)) throw new Error("mudança desconhecida");
    if (rodando) throw new Error("espere o pedido terminar");
    const dir = path.join(DIR_MUDANCAS, id), antesDir = path.join(dir, "antes");
    if (!fs.existsSync(antesDir)) throw new Error("não tenho a foto dessa mudança (talvez ela seja antiga e tenha sido descartada)");
    const meta = JSON.parse(fs.readFileSync(path.join(dir, "resultado.json"), "utf8")); if (meta.desfeito) throw new Error("essa mudança já foi desfeita");
    const antes = {}; const anda = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? anda(p) : (antes[A.relSeguro(antesDir, p)] = true); } }; anda(antesDir);
    const agora = fotografa(), aparte = path.join(dir, "removidos-no-desfazer");
    for (const rel of Object.keys(agora)) if (!(rel in antes)) {   // o que o agente criou vai de lado
      const para = path.join(aparte, rel); fs.mkdirSync(path.dirname(para), { recursive: true }); fs.renameSync(path.join(CONFIG, rel), para);
      for (let d = path.dirname(path.join(CONFIG, rel)); A.relSeguro(CONFIG, d) && !A.CAMADA_USUARIO.includes(A.relSeguro(CONFIG, d)); d = path.dirname(d)) { try { fs.rmdirSync(d); } catch { break; } }   // pastas que ficaram VAZIAS por isso somem (rmdir so remove pasta vazia)
    }
    for (const rel of Object.keys(antes)) { const destino = path.join(CONFIG, rel); if (!A.relSeguro(CONFIG, destino)) continue; fs.mkdirSync(path.dirname(destino), { recursive: true }); fs.copyFileSync(path.join(antesDir, rel), destino); }
    meta.desfeito = true; fs.writeFileSync(path.join(dir, "resultado.json"), JSON.stringify(meta, null, 2));
    return { restaurados: Object.keys(antes).length, guardadosAparte: Object.keys(agora).filter(r => !(r in antes)).length };
  }

  // ------------------------------------------------------------ IPC (a interface so enxerga estes comandos)
  const tenta = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, erro: e.message }; } };
  ipcMain.handle("agente-estado", () => estado());
  ipcMain.handle("agente-preparar", tenta(async () => ({ revisao: preparar() })));
  ipcMain.handle("agente-aprovar", tenta(async (_e, id) => { aprovar(Number(id)); return {}; }));
  ipcMain.handle("agente-pedir", async (_e, texto) => { try { const r = await pedir(texto); return r.precisaAprovar ? { ok: false, precisaAprovar: true } : { ok: true, ...r }; } catch (e) { return { ok: false, erro: e.message }; } });
  ipcMain.handle("agente-cancelar", () => cancelar());
  ipcMain.handle("agente-desfazer", tenta(async (_e, id) => ({ resultado: desfazer(String(id)) })));
  return { estado, preparar, aprovar, pedir, cancelar, desfazer, leAprovacao, get rodando() { return !!rodando; }, ARQ_APROVACAO, DIR_MUDANCAS };
};
