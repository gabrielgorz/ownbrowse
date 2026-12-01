// Importacao: achar perfis de outros navegadores, ler SEM tocar na origem, e guardar o resultado ate a pessoa decidir.
// As regras de formato e de limpeza ficam em importar.js (testadas). Aqui entra o que depende do disco e do SQLite.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const I = require("./importar.js");

const MAX_JSON = 20 * 1024 * 1024, MAX_ARQUIVO_ARC = 100 * 1024 * 1024, MAX_BANCO = 1024 * 1024 * 1024;

// Onde cada navegador guarda os perfis (so os CAMINHOS; nada e aberto aqui).
function raizes() {
  const h = os.homedir(), P = process.platform, local = process.env.LOCALAPPDATA || path.join(h, "AppData", "Local"), roaming = process.env.APPDATA || path.join(h, "AppData", "Roaming");
  const mac = path.join(h, "Library", "Application Support");
  const chromium = P === "darwin" ? { Chrome: path.join(mac, "Google", "Chrome"), Chromium: path.join(mac, "Chromium"), Edge: path.join(mac, "Microsoft Edge"), Brave: path.join(mac, "BraveSoftware", "Brave-Browser") }
    : P === "win32" ? { Chrome: path.join(local, "Google", "Chrome", "User Data"), Edge: path.join(local, "Microsoft", "Edge", "User Data"), Brave: path.join(local, "BraveSoftware", "Brave-Browser", "User Data"), Chromium: path.join(local, "Chromium", "User Data") }
    : { Chrome: path.join(h, ".config", "google-chrome"), Chromium: path.join(h, ".config", "chromium"), Edge: path.join(h, ".config", "microsoft-edge"), Brave: path.join(h, ".config", "BraveSoftware", "Brave-Browser") };
  const firefox = P === "darwin" ? path.join(mac, "Firefox", "Profiles") : P === "win32" ? path.join(roaming, "Mozilla", "Firefox", "Profiles") : path.join(h, ".mozilla", "firefox");
  const arc = P === "darwin" ? path.join(mac, "Arc", "StorableSidebar.json") : null;   // Windows: o Arc e um app empacotado com caminho variavel; a pessoa escolhe o arquivo
  return { chromium, firefox, arc };
}
const existe = p => { try { return fs.existsSync(p); } catch { return false; } };
const subpastas = d => { try { return fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };

module.exports = function criaImportador({ TESTE }) {
  let fontesConhecidas = new Map();   // id -> fonte (so o que foi DESCOBERTO pode ser lido)
  const pendentes = new Map(); let proxId = 1;

  // So lista (existencia de pastas e arquivos). Nada e lido.
  function fontes() {
    const lista = [];
    // EM TESTE NUNCA se olha para os lugares reais: o teste so enxerga os perfis falsos que ele mesmo injeta. (Um teste ja leu o Chrome de verdade
    // por causa de um nome parecido; isto garante que nao se repete.)
    if (TESTE) { try { for (const f of JSON.parse(process.env.NAVEGADOR_PERFIS || "[]")) lista.push({ nome: String(f.nome), tipo: f.tipo, dir: f.dir, arquivo: f.arquivo }); } catch { /* sem perfis de teste */ } }
    else descobreReais(lista);
    fontesConhecidas = new Map(lista.map((f, i) => [`f${i}`, f]));
    return [...fontesConhecidas].map(([id, f]) => ({ id, nome: f.nome, tipo: f.tipo }));
  }
  function descobreReais(lista) {
    const r = raizes();
    for (const [familia, raiz] of Object.entries(r.chromium)) for (const nome of subpastas(raiz)) {
      if (nome !== "Default" && !/^Profile \d+$/.test(nome)) continue;
      const dir = path.join(raiz, nome);
      if (existe(path.join(dir, "Bookmarks")) || existe(path.join(dir, "History"))) lista.push({ nome: `${familia} (${nome})`, tipo: "chromium", dir });
    }
    for (const nome of subpastas(r.firefox)) { const dir = path.join(r.firefox, nome); if (existe(path.join(dir, "places.sqlite"))) lista.push({ nome: `Firefox (${nome.replace(/^[a-z0-9]+\./i, "")})`, tipo: "firefox", dir }); }
    if (r.arc && existe(r.arc)) lista.push({ nome: "Arc (StorableSidebar.json)", tipo: "arquivo", arquivo: r.arc });
  }

  // Copia o banco (e o -wal, se houver) para uma pasta temporaria NOSSA e le a copia. O arquivo original nunca e aberto pelo SQLite
  // (abrir o original pode criar -wal/-shm ao lado dele, e travaria o navegador de origem).
  function consulta(arquivoOriginal, consultas) {
    const st = fs.statSync(arquivoOriginal); if (st.size > MAX_BANCO) throw new Error("o banco é grande demais (mais de 1 GB)");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "navegador-import-"));
    try {
      const copia = path.join(tmp, "copia.db");
      try { fs.copyFileSync(arquivoOriginal, copia); if (existe(arquivoOriginal + "-wal")) fs.copyFileSync(arquivoOriginal + "-wal", copia + "-wal"); }
      catch (e) { throw new Error(e.code === "EBUSY" || e.code === "EPERM" || e.code === "EACCES" ? "o arquivo está em uso: feche o outro navegador e tente de novo" : `não consegui copiar: ${e.message}`); }
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(copia);
      try {
        db.exec("PRAGMA query_only = ON");
        // Datas do Chrome (microssegundos desde 1601, ~1,3e16) passam de 2^53: o node:sqlite RECUSA devolver esses inteiros como Number. Le como BigInt e converte (perde so 1-2 microssegundos).
        return consultas.map(sql => { const st = db.prepare(sql); st.setReadBigInts(true); return st.all().map(l => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]))); });
      }
      catch (e) { throw new Error(`não entendi o banco (${e.message.split("\n")[0]})`); }
      finally { try { db.close(); } catch { /* ja fechado */ } }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }   // a copia some sempre
  }
  const leJson = arq => { const st = fs.statSync(arq); if (st.size > MAX_JSON) throw new Error("arquivo grande demais"); return JSON.parse(fs.readFileSync(arq, "utf8")); };

  function leFonte(f) {
    const avisos = []; let marcadores = [], historico = [];
    const tenta = (rotulo, fn) => { try { fn(); } catch (e) { avisos.push(`${rotulo}: ${e.message}`); } };
    if (f.tipo === "chromium") {
      if (existe(path.join(f.dir, "Bookmarks"))) tenta("marcadores", () => { marcadores = I.chromiumMarcadores(leJson(path.join(f.dir, "Bookmarks"))); });
      if (existe(path.join(f.dir, "History"))) tenta("histórico", () => { const [rows] = consulta(path.join(f.dir, "History"), ["select url, title, last_visit_time from urls where hidden = 0 order by last_visit_time desc limit 10000"]); historico = I.chromiumHistorico(rows); });
    } else if (f.tipo === "firefox") {
      const arq = path.join(f.dir, "places.sqlite");
      tenta("favoritos e histórico", () => {
        const [b, h] = consulta(arq, ["select b.id, b.type, b.parent, b.title, b.dateAdded, b.guid, p.url from moz_bookmarks b left join moz_places p on b.fk = p.id limit 200000",
          "select url, title, last_visit_date from moz_places where hidden = 0 and last_visit_date is not null order by last_visit_date desc limit 10000"]);
        marcadores = I.firefoxMarcadores(b); historico = I.firefoxHistorico(h);
      });
    } else if (f.tipo === "arquivo") {
      tenta("arquivo", () => {
        const arq = f.arquivo, ext = path.extname(arq).toLowerCase();
        if (!path.isAbsolute(arq) || ![".md", ".markdown", ".json"].includes(ext)) throw new Error("use o caminho completo de um .md (Arc Data Export) ou de um .json (StorableSidebar)");
        const st = fs.statSync(arq); if (!st.isFile() || st.size > MAX_ARQUIVO_ARC) throw new Error("arquivo inválido ou grande demais");
        const texto = fs.readFileSync(arq, "utf8");
        if (ext === ".json") { let j; try { j = JSON.parse(texto); } catch { throw new Error("não é um JSON válido"); } marcadores = I.arcJson(j); } else marcadores = I.arcMarkdown(texto);
        avisos.push("Arc: o formato não é documentado e não foi verificado contra um arquivo real; são importados todos os links achados (inclusive abas não fixadas), como marcadores, sem os espaços");
      });
    } else throw new Error("tipo de fonte desconhecido");
    if (!marcadores.length && !historico.length && avisos.length) throw new Error(avisos.join("; "));
    return { marcadores, historico, avisos };
  }

  // Le uma fonte DESCOBERTA (por id) ou um arquivo escolhido pela pessoa. Guarda o resultado; nada e importado ainda.
  function ler({ id, arquivo }) {
    let fonte;
    if (typeof arquivo === "string" && arquivo) fonte = { nome: `Arc (${path.basename(arquivo)})`, tipo: "arquivo", arquivo: arquivo.trim() };
    else { fonte = fontesConhecidas.get(String(id)); if (!fonte) throw new Error("fonte desconhecida: liste as fontes de novo"); }
    const r = leFonte(fonte), rev = proxId++;
    pendentes.set(rev, { ...r, nome: fonte.nome });
    return { id: rev, fonte: { nome: fonte.nome, tipo: fonte.tipo }, marcadores: { n: r.marcadores.length, amostra: I.amostra(r.marcadores) }, historico: { n: r.historico.length, amostra: I.amostra(r.historico) }, avisos: r.avisos };
  }
  const consome = id => { const p = pendentes.get(id); pendentes.delete(id); return p || null; };
  const descarta = id => pendentes.delete(id);
  return { fontes, ler, consome, descarta };
};
