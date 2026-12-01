// Perfis de terminal: regras PURAS (validar propostas, comparar com o aprovado, montar o comando sem shell), testadas com `npm test`.
// Uma "proposta" vem de terminais.json, que o agente de IA pode escrever: e dado NAO confiavel. So vira um terminal depois de a pessoa aprovar
// o comando exato, e a aprovacao e selada fora da pasta que o agente escreve (terminalhost.js).
const path = require("node:path");
const crypto = require("node:crypto");
const { canonico } = require("./selos.js");

const MAX_PERFIS = 20, MAX_ABERTOS = 8, MAX_ARGS = 40;
const CONTROLE = /[\u0000-\u001f\u007f]/;
// O comando e um PROGRAMA (nome ou caminho), nunca uma linha de shell: nada de aspas, ponto e virgula, pipes, redirecionamentos, expansoes.
const PROIBIDO_NO_COMANDO = /["'`;&|$<>()*?!{}\[\]#\\]/;

function validaProposta(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return { erro: "cada terminal precisa ser um objeto" };
  const nome = typeof p.nome === "string" ? p.nome.trim() : "";
  if (!nome || nome.length > 40 || CONTROLE.test(nome)) return { erro: '"nome" precisa ter de 1 a 40 caracteres, sem controle' };
  const comando = typeof p.comando === "string" ? p.comando.trim() : "";
  if (!comando || comando.length > 300 || CONTROLE.test(comando)) return { erro: `"comando" de «${nome}» precisa ser um texto de até 300 caracteres` };
  if (PROIBIDO_NO_COMANDO.test(comando.replace(/^[A-Za-z]:\\/, "C:/").replace(/\\/g, "/"))) return { erro: `"comando" de «${nome}» é um programa, não uma linha de shell: sem aspas, ; & | $ < > ( ) * ? ! { } [ ] #` };
  const args = p.args === undefined ? [] : p.args;
  if (!Array.isArray(args) || args.length > MAX_ARGS || args.some(a => typeof a !== "string" || a.length > 500 || CONTROLE.test(a))) return { erro: `"args" de «${nome}» precisa ser uma lista de até ${MAX_ARGS} textos (cada um até 500 caracteres, sem controle)` };
  const cwd = p.cwd === undefined ? "~" : p.cwd;
  if (typeof cwd !== "string" || !cwd || cwd.length > 300 || CONTROLE.test(cwd) || !(cwd === "~" || cwd.startsWith("~/") || cwd.startsWith("~\\") || path.isAbsolute(cwd) || /^[A-Za-z]:[\\/]/.test(cwd))) return { erro: `"cwd" de «${nome}» precisa ser ~, ~/pasta ou um caminho completo` };
  return { perfil: { nome, comando, args: [...args], cwd } };
}
// Le terminais.json (uma lista, ou { terminais: [...] }): devolve os validos e o motivo de cada recusado. Nada aqui executa nada.
function limpaPropostas(json) {
  const lista = Array.isArray(json) ? json : (json && Array.isArray(json.terminais) ? json.terminais : null);
  if (!lista) return { validos: [], recusados: json === undefined || json === null ? [] : [{ motivo: "terminais.json precisa ser uma lista de terminais" }] };
  const validos = [], recusados = [], nomes = new Set();
  for (const p of lista.slice(0, MAX_PERFIS * 2)) {
    const r = validaProposta(p);
    if (r.erro) { recusados.push({ nome: typeof p?.nome === "string" ? p.nome.slice(0, 40) : undefined, motivo: r.erro }); continue; }
    if (nomes.has(r.perfil.nome.toLowerCase())) { recusados.push({ nome: r.perfil.nome, motivo: "nome repetido" }); continue; }
    if (validos.length >= MAX_PERFIS) { recusados.push({ nome: r.perfil.nome, motivo: `mais de ${MAX_PERFIS} terminais` }); continue; }
    nomes.add(r.perfil.nome.toLowerCase()); validos.push(r.perfil);
  }
  return { validos, recusados };
}

// A identidade do que foi aprovado: o que sera EXECUTADO (comando resolvido, argumentos, pasta). Mudar qualquer um e outro perfil.
const idDe = ({ comando, args, cwd }) => crypto.createHash("sha256").update(canonico({ comando, args, cwd })).digest("hex").slice(0, 16);
// Compara uma proposta com o que a pessoa ja aprovou: "aprovado" | "mudou" (mesmo nome, outro comando: precisa aprovar de novo) | "nova".
function estadoDaProposta(aprovados, proposta) {
  const igual = aprovados.find(a => a.proposto && a.proposto.comando === proposta.comando && canonico(a.proposto.args) === canonico(proposta.args) && a.proposto.cwd === proposta.cwd && a.nome === proposta.nome);
  if (igual) return { estado: "aprovado", perfil: igual };
  return aprovados.some(a => a.nome.toLowerCase() === proposta.nome.toLowerCase()) ? { estado: "mudou" } : { estado: "nova" };
}
function expandeCwd(cwd, home) {
  if (cwd === "~") return home;
  if (cwd.startsWith("~/") || cwd.startsWith("~\\")) return path.join(home, cwd.slice(2));
  return cwd;
}
// Como o programa e iniciado. SEM interpretar o comando num shell: o programa e os argumentos viram argv ("$0" "$@"), nunca texto de shell.
// Em macOS/Linux usa o shell de LOGIN interativo so para herdar o PATH da pessoa (nvm, npm global): um app aberto pelo Finder nao o tem.
function comoIniciar({ plataforma, shell, programa, args, ehShell }) {
  if (plataforma === "win32") return { arquivo: programa, args };
  if (ehShell) return { arquivo: programa, args: ["-l", ...args] };
  return { arquivo: shell, args: ["-l", "-i", "-c", 'exec "$0" "$@"', programa, ...args] };
}
function shellDoSistema({ plataforma, env, existe }) {
  if (plataforma === "win32") return env.ComSpec || "cmd.exe";
  if (env.SHELL && path.isAbsolute(env.SHELL) && existe(env.SHELL)) return env.SHELL;
  return plataforma === "darwin" ? "/bin/zsh" : "/bin/bash";
}
// Sugestoes do proprio app (nao dependem de terminais.json): continuam precisando de aprovacao.
const integrados = ({ shell, temClaude }) => [{ nome: "Shell do sistema", comando: shell, args: [], cwd: "~", ehShell: true }, ...(temClaude ? [{ nome: "Claude Code", comando: "claude", args: [], cwd: "~" }] : [])];
module.exports = { MAX_PERFIS, MAX_ABERTOS, validaProposta, limpaPropostas, idDe, estadoDaProposta, expandeCwd, comoIniciar, shellDoSistema, integrados };
