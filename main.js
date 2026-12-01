// Processo principal: janela, abas (uma WebContentsView por aba), menu de teclas e a vigia dos arquivos de config/.
// Roda igual no macOS, Windows e Linux: so usa caminhos do `path`, atalhos "CommandOrControl" e nada especifico de sistema.
const { app, BrowserWindow, WebContentsView, ipcMain, Menu } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { resolve, permitida, validaAjustes, validaTeclas } = require("./url.js");

const CONFIG = process.env.NAVEGADOR_CONFIG || path.join(__dirname, "config");
const TESTE = process.argv.includes("--teste"), MEDIR = process.argv.includes("--medir");
let win, abas = [], ativa = null, proxId = 1, area = { x: 0, y: 80, width: 800, height: 600 };
let cfg = { ajustes: null, teclas: null, css: "" };

// ---------------------------------------------------------------- config (arquivos que o agente edita)
function le(nome) { return fs.readFileSync(path.join(CONFIG, nome), "utf8"); }
function carregaConfig() {
  const erros = [];
  const novo = { ...cfg };
  try { const a = JSON.parse(le("ajustes.json")); const e = validaAjustes(a); e ? erros.push(`ajustes.json: ${e}`) : (novo.ajustes = a); } catch (e) { erros.push(`ajustes.json: ${e.message}`); }
  try { const t = JSON.parse(le("teclas.json")); const e = validaTeclas(t); e ? erros.push(`teclas.json: ${e}`) : (novo.teclas = t); } catch (e) { erros.push(`teclas.json: ${e.message}`); }
  try { novo.css = le("estilo.css"); } catch (e) { erros.push(`estilo.css: ${e.message}`); }
  cfg = novo;   // so o que passou na validacao muda; o resto fica na ultima versao boa
  const arq = path.join(CONFIG, "erro.txt");
  if (erros.length) fs.writeFileSync(arq, erros.join("\n") + "\n"); else fs.rmSync(arq, { force: true });
  montaMenu();
  win?.webContents.send("config", { ajustes: cfg.ajustes, css: cfg.css, erros });
}
function vigia() {
  let t;
  fs.watch(CONFIG, (_ev, nome) => { if (nome === "erro.txt") return; clearTimeout(t); t = setTimeout(carregaConfig, 150); });
}

// ---------------------------------------------------------------- menu = teclas.json
const ACOES = {
  "nova-aba": () => novaAba(), "fechar-aba": () => ativa && fechaAba(ativa),
  "foco-endereco": () => win.webContents.send("foco-endereco"),
  "recarregar": () => ativaWC()?.reload(), "voltar": () => ativaWC()?.navigationHistory.goBack(), "avancar": () => ativaWC()?.navigationHistory.goForward(),
  "aba-proxima": () => vai(1), "aba-anterior": () => vai(-1), "inspecionar-interface": () => win.webContents.toggleDevTools(),
};
function montaMenu() {
  const itens = Object.entries(cfg.teclas || {}).map(([tecla, acao]) => ({ label: acao, accelerator: tecla, click: ACOES[acao] }));
  const edit = process.platform === "darwin" ? [{ role: "appMenu" }] : [];
  Menu.setApplicationMenu(Menu.buildFromTemplate([...edit, { label: "Navegador", submenu: itens }, { role: "editMenu" }]));
}

// ---------------------------------------------------------------- abas
const ativaWC = () => abas.find(a => a.id === ativa)?.view?.webContents;
function estado() {
  win?.webContents.send("abas", { ativa, abas: abas.map(a => ({ id: a.id, titulo: a.titulo, url: a.url, carregando: a.carregando, dormindo: a.dormindo })) });
}
function posiciona() { const a = abas.find(x => x.id === ativa); a?.view?.setBounds({ x: Math.round(area.x), y: Math.round(area.y), width: Math.round(area.width), height: Math.round(area.height) }); }
// Cria (ou recria, ao acordar) a pagina de uma aba. Conteudo de site: sem Node, sem preload, isolado e em sandbox. Nada da interface vaza para ele.
function criaView(a) {
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
  const wc = view.webContents;
  a.view = view;
  wc.on("page-title-updated", (_e, t) => { a.titulo = t; estado(); });
  wc.on("did-start-loading", () => { a.carregando = true; estado(); });
  wc.on("did-stop-loading", () => { a.carregando = false; estado(); });
  wc.on("did-navigate", (_e, u) => { a.url = u; estado(); });
  wc.on("did-navigate-in-page", (_e, u) => { a.url = u; estado(); });
  wc.on("will-navigate", (e, u) => { if (!permitida(u)) e.preventDefault(); });
  wc.setWindowOpenHandler(({ url: u }) => { if (permitida(u)) setImmediate(() => novaAba(u)); return { action: "deny" }; });
  return view;
}
function novaAba(entrada) {
  const url = resolve(entrada, cfg.ajustes?.busca) || cfg.ajustes?.inicio || "about:blank";
  const a = { id: proxId++, view: null, titulo: "Nova aba", url, carregando: true, ultimoUso: Date.now(), dormindo: false };
  criaView(a);
  abas.push(a);
  ativaAba(a.id);
  a.view.webContents.loadURL(url);
  return a;
}
function ativaAba(id) {
  const velha = abas.find(a => a.id === ativa);
  if (velha) { win.contentView.removeChildView(velha.view); velha.ultimoUso = Date.now(); }
  ativa = id;
  const a = abas.find(x => x.id === id);
  if (a) {
    if (a.dormindo) { criaView(a); a.dormindo = false; a.carregando = true; a.view.webContents.loadURL(a.url); }   // acorda: recarrega o endereco (shortcut: o historico de voltar/avancar da aba se perde ao dormir)
    a.ultimoUso = Date.now();
    win.contentView.addChildView(a.view); posiciona(); a.view.webContents.focus();
  }
  estado();
}
// Dormir = destruir a pagina (libera a memoria do renderer) e guardar so endereco e titulo. Nao dorme: a aba ativa, a que toca som, a que esta carregando.
function dormeAbasParadas() {
  const min = cfg.ajustes?.dormir_apos_min;
  if (!min) return;
  let mudou = false;
  for (const a of abas) {
    if (a.id === ativa || a.dormindo || a.carregando || Date.now() - a.ultimoUso < min * 60000) continue;
    const wc = a.view.webContents;
    if (wc.isDestroyed() || wc.isCurrentlyAudible()) continue;
    wc.close();
    a.view = null; a.dormindo = true; mudou = true;
  }
  if (mudou) estado();
}
function fechaAba(id) {
  const i = abas.findIndex(a => a.id === id);
  if (i < 0) return;
  const [a] = abas.splice(i, 1);
  if (ativa === id) win.contentView.removeChildView(a.view);
  if (a.view) a.view.webContents.close();
  if (!abas.length) return novaAba();
  if (ativa === id) ativaAba(abas[Math.min(i, abas.length - 1)].id); else estado();
}
function vai(d) { const i = abas.findIndex(a => a.id === ativa); if (i >= 0) ativaAba(abas[(i + d + abas.length) % abas.length].id); }

// ---------------------------------------------------------------- ponte com a interface (so estes comandos existem)
ipcMain.handle("pronto", () => { carregaConfig(); estado(); return { ajustes: cfg.ajustes, css: cfg.css }; });
ipcMain.on("area", (_e, r) => { if (TESTE) console.log("area recebida", JSON.stringify(r)); area = { x: r.x, y: r.y, width: Math.max(0, r.width), height: Math.max(0, r.height) }; posiciona(); });
ipcMain.on("nova-aba", (_e, entrada) => novaAba(typeof entrada === "string" ? entrada : undefined));
ipcMain.on("fechar-aba", (_e, id) => fechaAba(id));
ipcMain.on("ativar-aba", (_e, id) => ativaAba(id));
ipcMain.on("ir", (_e, entrada) => { const u = resolve(String(entrada), cfg.ajustes?.busca); if (u) ativaWC()?.loadURL(u); });
ipcMain.on("acao", (_e, nome) => { if (["recarregar", "voltar", "avancar"].includes(nome)) ACOES[nome](); });

// ---------------------------------------------------------------- partida
app.whenReady().then(() => {
  win = new BrowserWindow({ width: 1280, height: 820, minWidth: 640, minHeight: 420, title: "Navegador",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  if (process.platform !== "darwin") win.setMenuBarVisibility(false);   // Windows/Linux: sem barra de menu; os atalhos do teclas.json continuam valendo
  win.loadFile(path.join(__dirname, "shell", "index.html"));
  win.webContents.on("will-navigate", e => e.preventDefault());                 // a interface nunca navega para fora
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.once("did-finish-load", () => {
    novaAba();
    vigia();
    setInterval(dormeAbasParadas, 5000);
    if (TESTE) autoteste();
    if (MEDIR) medir();
  });
  win.on("resize", posiciona);
});
app.on("window-all-closed", () => app.quit());

// `npm run selftest`: abre uma aba, troca o estilo, tira um print da janela e sai. Serve para conferir sem olhar a tela.
async function autoteste() {
  const sai = (c, m) => { console.log(m); app.exit(c); };
  try {
    await new Promise(r => setTimeout(r, 2500));
    const antes = abas.length;
    novaAba("example.com");
    await new Promise(r => setTimeout(r, 3500));
    const css = path.join(CONFIG, "estilo.css"), orig = fs.readFileSync(css, "utf8");
    fs.writeFileSync(css, orig + "\n:root { --cor-destaque: #e11d48; }\n");
    await new Promise(r => setTimeout(r, 800));
    const cor = await win.webContents.executeJavaScript("getComputedStyle(document.documentElement).getPropertyValue('--cor-destaque').trim()");
    fs.writeFileSync(css, orig);
    const img = await win.capturePage();
    fs.writeFileSync(path.join(__dirname, "selftest.png"), img.toPNG());
    const ativaAba_ = abas.find(x => x.id === ativa), pag = await ativaAba_.view.webContents.capturePage();   // a aba e uma view a parte: o print da janela nao a inclui
    fs.writeFileSync(path.join(__dirname, "selftest-pagina.png"), pag.toPNG());
    const b = ativaAba_.view.getBounds(), texto = await ativaAba_.view.webContents.executeJavaScript("document.body.innerText.slice(0,60)");
    console.log("limites da aba", JSON.stringify(b), "| texto da pagina:", JSON.stringify(texto));
    const bmp = pag.toBitmap(), cores = new Set();
    for (let i = 0; i < bmp.length; i += 4 * 7) cores.add((bmp[i] << 16) | (bmp[i + 1] << 8) | bmp[i + 2]);   // pagina em branco/preta tem 1 cor; texto antialiased tem dezenas
    console.log(`pagina desenhada: ${pag.getSize().width}x${pag.getSize().height}, ${cores.size} cores distintas`);
    // layout lateral: a pagina tem de se mover para a direita das abas
    const aj = path.join(CONFIG, "ajustes.json"), ajOrig = fs.readFileSync(aj, "utf8");
    fs.writeFileSync(aj, ajOrig.replace('"topo"', '"lateral"'));
    await new Promise(r => setTimeout(r, 900));
    const lateral = abas.find(x => x.id === ativa).view.getBounds();
    // config quebrada: a janela continua no ultimo layout bom e o erro aparece
    fs.writeFileSync(aj, "{ isto nao e json");
    await new Promise(r => setTimeout(r, 900));
    const erroVisivel = await win.webContents.executeJavaScript("!document.querySelector('#erro').hidden"), manteve = cfg.ajustes.abas === "lateral" && fs.existsSync(path.join(CONFIG, "erro.txt"));
    fs.writeFileSync(aj, ajOrig);
    await new Promise(r => setTimeout(r, 900));
    const limpou = !fs.existsSync(path.join(CONFIG, "erro.txt"));
    console.log(`lateral: pagina em x=${lateral.x}; config quebrada: erro na tela=${erroVisivel}, manteve ultimo bom=${manteve}; apos corrigir erro some=${limpou}`);
    const ok2 = lateral.x > 100 && erroVisivel && manteve && limpou;
    const ok = ok2 && abas.length === antes + 1 && cor === "#e11d48" && abas.at(-1).url.startsWith("https://example.com") && b.width > 300 && cores.size > 10;
    sai(ok ? 0 : 1, `abas ${antes}->${abas.length}, url=${abas.at(-1).url}, estilo recarregado=${cor === "#e11d48"} (${cor}) => ${ok ? "OK" : "FALHOU"}`);
  } catch (e) { sai(1, "FALHOU: " + e.message); }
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
const espera = ms => new Promise(r => setTimeout(r, ms));
async function medir() {
  const sai = (c, m) => { console.log(m); app.exit(c); };
  try {
    const i = process.argv.indexOf("--limite-mb"), limite = i > 0 ? Number(process.argv[i + 1]) : null;
    const raiz = process.platform === "darwin" ? path.resolve(process.execPath, "../../..") : path.dirname(process.execPath);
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
