// Arquivo de abas: guarda em userData/arquivo.json (so o navegador escreve; fora da pasta que o agente edita) o que saiu da barra lateral por ficar parado.
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const AQ = require("./arquivo.js");

module.exports = function criaArquivo({ DADOS, abre }) {
  const ARQ = path.join(DADOS, "arquivo.json");
  const le = () => { try { return AQ.limpaArquivo(JSON.parse(fs.readFileSync(ARQ, "utf8"))); } catch { return []; } };
  const grava = abas => { try { fs.mkdirSync(DADOS, { recursive: true }); fs.writeFileSync(ARQ + ".tmp", JSON.stringify({ versao: 1, abas }, null, 2)); fs.renameSync(ARQ + ".tmp", ARQ); } catch (e) { console.error("nao salvou o arquivo de abas:", e.message); } };
  const guarda = novas => { if (novas.length) grava(AQ.adiciona(le(), novas)); };
  ipcMain.handle("arquivo-lista", () => le());
  ipcMain.handle("arquivo-reabrir", (_e, url, em) => {   // pelo endereco + data: tira do arquivo e abre numa aba nova (o endereco passa pela validacao normal de abrir)
    const todas = le(), i = todas.findIndex(x => x.url === url && x.em === em); if (i < 0) return { ok: false, erro: "essa aba não está mais no arquivo" };
    const [x] = todas.splice(i, 1); grava(todas); abre(x.url); return { ok: true };
  });
  ipcMain.handle("arquivo-limpar", () => { grava([]); return { ok: true }; });
  return { le, guarda, ARQ };
};
