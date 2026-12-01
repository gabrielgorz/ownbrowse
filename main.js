// Processo principal: janela, abas (uma WebContentsView por aba), menu de teclas e a vigia dos arquivos de config/.
// Roda igual no macOS, Windows e Linux: so usa caminhos do `path`, atalhos "CommandOrControl" e nada especifico de sistema.
const { app, BrowserWindow, WebContentsView, ipcMain, Menu } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { resolve, permitida, validaAjustes, validaTeclas } = require("./url.js");

const CONFIG = process.env.NAVEGADOR_CONFIG || path.join(__dirname, "config");
const TESTE = process.argv.includes("--teste");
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
const ativaWC = () => abas.find(a => a.id === ativa)?.view.webContents;
function estado() {
  win?.webContents.send("abas", { ativa, abas: abas.map(a => ({ id: a.id, titulo: a.titulo, url: a.url, carregando: a.carregando })) });
}
function posiciona() { const a = abas.find(x => x.id === ativa); a?.view.setBounds({ x: Math.round(area.x), y: Math.round(area.y), width: Math.round(area.width), height: Math.round(area.height) }); }
function novaAba(entrada) {
  const url = resolve(entrada, cfg.ajustes?.busca) || cfg.ajustes?.inicio || "about:blank";
  // Conteudo de site: sem Node, sem preload, isolado e em sandbox. Nada da interface vaza para ele.
  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
  const a = { id: proxId++, view, titulo: "Nova aba", url, carregando: true };
  const wc = view.webContents;
  wc.on("page-title-updated", (_e, t) => { a.titulo = t; estado(); });
  wc.on("did-start-loading", () => { a.carregando = true; estado(); });
  wc.on("did-stop-loading", () => { a.carregando = false; estado(); });
  wc.on("did-navigate", (_e, u) => { a.url = u; estado(); });
  wc.on("did-navigate-in-page", (_e, u) => { a.url = u; estado(); });
  wc.on("will-navigate", (e, u) => { if (!permitida(u)) e.preventDefault(); });
  wc.setWindowOpenHandler(({ url: u }) => { if (permitida(u)) setImmediate(() => novaAba(u)); return { action: "deny" }; });
  abas.push(a);
  ativaAba(a.id);
  wc.loadURL(url);
  return a;
}
function ativaAba(id) {
  const velha = abas.find(a => a.id === ativa);
  if (velha) win.contentView.removeChildView(velha.view);
  ativa = id;
  const a = abas.find(x => x.id === id);
  if (a) { win.contentView.addChildView(a.view); posiciona(); a.view.webContents.focus(); }
  estado();
}
function fechaAba(id) {
  const i = abas.findIndex(a => a.id === id);
  if (i < 0) return;
  const [a] = abas.splice(i, 1);
  if (ativa === id) win.contentView.removeChildView(a.view);
  a.view.webContents.close();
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
    if (TESTE) autoteste();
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
