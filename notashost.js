// Notas: um .md por nota em userData/notas/ (so o navegador escreve; privado). Remover MOVE para notas/.removidas/ (nada e apagado de vez).
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const N = require("./notas.js");

module.exports = function criaNotas({ DADOS }) {
  const DIR = path.join(DADOS, "notas"), REM = path.join(DIR, ".removidas");
  const existe = n => fs.existsSync(path.join(DIR, n));
  function lista() {
    let nomes; try { nomes = fs.readdirSync(DIR).filter(N.nomeValido).sort().reverse().slice(0, N.MAX_NOTAS); } catch { return []; }
    return nomes.map(nome => { try { const p = path.join(DIR, nome), st = fs.lstatSync(p); if (!st.isFile() || st.size > N.MAX_TEXTO * 4) return null; const texto = N.limpaTexto(fs.readFileSync(p, "utf8")); return { nome, titulo: N.tituloDe(texto), texto }; } catch { return null; } }).filter(Boolean);
  }
  function cria(texto, pagina) {
    const corpo = N.montaNota(texto, pagina); if (!corpo) throw new Error("a nota está vazia");
    fs.mkdirSync(DIR, { recursive: true });
    const nome = N.nomeDoArquivo(corpo, Date.now(), existe); fs.writeFileSync(path.join(DIR, nome), corpo + "\n", { flag: "wx" }); return nome;
  }
  function remove(nome) {
    if (!N.nomeValido(nome) || !existe(nome)) throw new Error("essa nota não existe mais");
    fs.mkdirSync(REM, { recursive: true }); let destino = path.join(REM, nome); if (fs.existsSync(destino)) destino = path.join(REM, `${Date.now()}-${nome}`);
    fs.renameSync(path.join(DIR, nome), destino);
  }
  const tenta = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, erro: e.message }; } };
  ipcMain.handle("notas-lista", () => lista());
  ipcMain.handle("notas-criar", tenta(async (_e, texto, pagina) => ({ nome: cria(String(texto ?? ""), pagina && typeof pagina === "object" ? { url: pagina.url, titulo: pagina.titulo } : null) })));
  ipcMain.handle("notas-remover", tenta(async (_e, nome) => { remove(String(nome)); return {}; }));
  return { lista, cria, remove, DIR, REM };
};
