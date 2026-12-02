// Configuracoes de seguranca da PESSOA (a engrenagem): por padrao, plugins, boosts e terminais propostos valem sem tela de aprovacao;
// quem quiser a trava liga "Pedir minha aprovacao". Fica em userData e SELADA (HMAC, chave fora da pasta do agente): o agente de IA nao consegue desligar a trava de quem a ligou.
// Arquivo ausente = padrao (automatico). Arquivo presente mas adulterado ou ilegivel = trava LIGADA (o lado seguro).
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const S = require("./selos.js");

module.exports = function criaSeguranca({ DADOS, chave }) {
  const ARQ = path.join(DADOS, "seguranca.json"), corpo = pedir => ({ versao: 1, pedirAprovacao: pedir });
  function pedir() {
    let txt; try { txt = fs.readFileSync(ARQ, "utf8"); } catch (e) { return e.code === "ENOENT" ? false : true; }
    try { const r = JSON.parse(txt); return typeof r.pedirAprovacao === "boolean" && S.confere(chave(), corpo(r.pedirAprovacao), r.selo) ? r.pedirAprovacao : true; } catch { return true; }
  }
  function define(valor) {
    if (typeof valor !== "boolean") throw new Error("valor inválido");
    const k = chave(); if (!S.chaveOk(k)) throw new Error("sem a chave de selo");
    fs.mkdirSync(DADOS, { recursive: true }); fs.writeFileSync(ARQ + ".tmp", JSON.stringify({ ...corpo(valor), selo: S.sela(k, corpo(valor)) }, null, 2)); fs.renameSync(ARQ + ".tmp", ARQ);
  }
  ipcMain.handle("seguranca-ler", () => ({ pedirAprovacao: pedir() }));
  ipcMain.handle("seguranca-gravar", (_e, valor) => { try { define(valor); return { ok: true, pedirAprovacao: pedir() }; } catch (e) { return { ok: false, erro: e.message }; } });
  return { pedir, define, ARQ };
};
