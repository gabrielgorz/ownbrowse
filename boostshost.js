// Boosts (CSS por site): propostas em boosts.json (o agente escreve la, NAO confiavel), aprovacao selada fora da pasta de config, e a injecao na pagina.
// So CSS: nada de JavaScript. As regras puras (validar, casar o site, comparar com o aprovado) ficam em boosts.js (testadas).
const fs = require("node:fs");
const path = require("node:path");
const { ipcMain } = require("electron");
const BO = require("./boosts.js");
const S = require("./selos.js");

module.exports = function criaBoosts({ CONFIG, DADOS, chave, paginas, aoMudar, automatico = () => false }) {
  const ARQ_PROPOSTAS = path.join(CONFIG, "boosts.json"), ARQ_APROVADOS = path.join(DADOS, "boosts-aprovados.json");
  const ARQ_DESLIGADOS = path.join(DADOS, "boosts-desligados.json");
  const pendentes = new Map(), inseridos = new WeakMap(); let proxPend = 1, assinatura = "";   // wc -> chave do CSS que inserimos nele

  function propostas() {
    let json; try { json = JSON.parse(fs.readFileSync(ARQ_PROPOSTAS, "utf8")); } catch (e) { json = e.code === "ENOENT" ? undefined : "invalido"; }
    return BO.limpaPropostas(json);
  }
  const corpo = boosts => ({ versao: 1, boosts });
  function leAprovados() {
    try {
      const r = JSON.parse(fs.readFileSync(ARQ_APROVADOS, "utf8"));
      if (!Array.isArray(r.boosts) || !S.confere(chave(), corpo(r.boosts), r.selo)) return [];   // editado fora do navegador: nada vale
      return r.boosts.filter(b => b && typeof b.css === "string" && Array.isArray(b.sites) && b.id === BO.idDe(b));   // o id confere com o conteudo: nao se troca o CSS mantendo o id
    } catch { return []; }
  }
  function salva(boosts) {
    const k = chave(); if (!S.chaveOk(k)) throw new Error("sem a chave de selo");
    fs.mkdirSync(DADOS, { recursive: true }); fs.writeFileSync(ARQ_APROVADOS + ".tmp", JSON.stringify({ ...corpo(boosts), selo: S.sela(k, corpo(boosts)) }, null, 2)); fs.renameSync(ARQ_APROVADOS + ".tmp", ARQ_APROVADOS);
    reaplicaTudo(); aoMudar?.();
  }
  // Modo automatico (padrao): toda proposta VALIDA de boosts.json vale na hora (so CSS filtrado), exceto as que a pessoa desligou. Com a trava ligada, so o aprovado e selado.
  const desligados = () => { try { const r = JSON.parse(fs.readFileSync(ARQ_DESLIGADOS, "utf8")); return Array.isArray(r) ? r.filter(x => typeof x === "string").slice(0, 100) : []; } catch { return []; } };
  const efetivos = () => automatico() ? propostas().validos.filter(b => !desligados().includes(b.nome)) : leAprovados();
  function liga(nome, ligado) { const d = desligados().filter(x => x !== nome); if (!ligado) d.push(nome); fs.mkdirSync(DADOS, { recursive: true }); fs.writeFileSync(ARQ_DESLIGADOS, JSON.stringify(d)); reaplicaTudo(); aoMudar?.(); }
  const assinaturaAtual = () => { let m = 0; try { m = fs.statSync(ARQ_PROPOSTAS).mtimeMs; } catch { /* sem arquivo */ } return `${automatico()}|${m}|${desligados().join(",")}`; };
  const checa = () => { const a = assinaturaAtual(); if (a !== assinatura) { assinatura = a; reaplicaTudo(); aoMudar?.(); } };   // o vigia chama: editou o boosts.json ou trocou a trava, a pagina muda sozinha
  function lista() {
    if (automatico()) { const off = desligados(), { validos, recusados } = propostas(); return { automatico: true, itens: validos.map(p => ({ nome: p.nome, sites: p.sites, estado: off.includes(p.nome) ? "desligado" : "automatico", id: null })), recusados }; }
    const ap = leAprovados(), { validos, recusados } = propostas();
    const itens = validos.map(p => { const e = BO.estadoDaProposta(ap, p); return { nome: p.nome, sites: p.sites, estado: e.estado, id: e.boost?.id || null }; });
    // aprovado cuja proposta sumiu (ou mudou) continua valendo ate a pessoa revogar: mostra para ela poder desligar
    for (const a of ap) if (!validos.some(p => p.nome === a.nome && BO.idDe(p) === a.id)) itens.push({ nome: a.nome, sites: a.sites, estado: "orfao", id: a.id });
    return { automatico: false, itens, recusados };
  }
  function preparar(nome) {
    const p = propostas().validos.find(x => x.nome === nome); if (!p) throw new Error("boost desconhecido");
    const id = proxPend++; pendentes.set(id, p);
    return { id, nome: p.nome, sites: p.sites, css: p.css, linhas: p.css.split("\n").length };
  }
  function aprovar(id) {
    const p = pendentes.get(id); pendentes.delete(id); if (!p) throw new Error("a aprovação expirou: peça de novo");
    const novo = { id: BO.idDe(p), nome: p.nome, sites: p.sites, css: p.css, aprovadoEm: Date.now() };
    salva([...leAprovados().filter(a => a.nome.toLowerCase() !== p.nome.toLowerCase()), novo]);   // aprovar de novo o mesmo nome substitui o antigo
    return novo.id;
  }
  function revogar(id) { const ap = leAprovados(); if (ap.some(a => a.id === id)) salva(ap.filter(a => a.id !== id)); }

  // ---- injecao: so em paginas http(s), no quadro principal; ao navegar o CSS some sozinho e volta no proximo dom-ready
  async function aplica(wc) {
    if (!wc || wc.isDestroyed()) return;
    const antigo = inseridos.get(wc); inseridos.delete(wc);
    if (antigo) { try { await wc.removeInsertedCSS(antigo); } catch { /* a pagina ja trocou */ } }
    const css = BO.cssParaUrl(efetivos(), wc.getURL()); if (!css || wc.isDestroyed()) return;
    try { inseridos.set(wc, await wc.insertCSS(css)); } catch { /* pagina fechou no meio */ }
  }
  const reaplicaTudo = () => { for (const wc of paginas()) aplica(wc); };

  const tenta = fn => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, erro: e.message }; } };
  ipcMain.handle("boosts-lista", () => lista());
  ipcMain.handle("boosts-preparar", tenta(async (_e, nome) => ({ revisao: preparar(String(nome)) })));
  ipcMain.handle("boosts-aprovar", tenta(async (_e, id) => { aprovar(Number(id)); return {}; }));
  ipcMain.handle("boosts-ligar", tenta(async (_e, nome, ligado) => { if (!automatico()) throw new Error("com a trava ligada, use revisar e ligar"); liga(String(nome), ligado === true); return {}; }));
  ipcMain.handle("boosts-revogar", tenta(async (_e, id) => { revogar(String(id)); return {}; }));
  return { lista, preparar, aprovar, revogar, aplica, checa, liga, efetivos, leAprovados, ARQ_APROVADOS, ARQ_PROPOSTAS };
};
