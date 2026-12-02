// Pedir uma mudanca ao agente de IA pelo "+": regras PURAS (pedido, prompt, comando, diff, camada do usuario), testadas com `npm test`.
// O agente e um programa externo (hoje: o Claude Code). Aqui nada executa nada: so monta o que sera executado e confere o resultado.
const path = require("node:path");

// O que o agente pode mexer e o que a foto "antes/depois" cobre: a camada da PESSOA. Nunca o lock, nem os arquivos gerados.
const CAMADA_USUARIO = ["ajustes.json", "teclas.json", "estilo.css", "minhas-instrucoes.md", "terminais.json", "boosts.json", "interface", "plugins", "meus-plugins"];
const IGNORAR = [".removidos"];   // pasta de plugins removidos/antigos: nao entra na foto (so cresceria)
const MAX_PEDIDO = 2000;

// O texto que a pessoa digitou: 1 a 2000 caracteres, sem caracteres de controle (exceto quebra de linha).
function validaPedido(t) {
  if (typeof t !== "string") return { erro: "o pedido precisa ser um texto" };
  const s = t.replace(/\r\n/g, "\n").trim();
  if (!s) return { erro: "digite o que você quer mudar" };
  if (s.length > MAX_PEDIDO) return { erro: `o pedido passa de ${MAX_PEDIDO} caracteres` };
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(s)) return { erro: "o pedido tem caracteres inválidos" };
  return { pedido: s };
}

// O que o agente recebe. O pedido vai entre aspas triplas e e DADO da pessoa; as regras vem de nos.
function montaPrompt(pedido) {
  return `Você está ajustando o navegador "Navegador" a pedido da pessoa que o usa. Esta pasta é a configuração dela.
Leia AGENTS.md (nesta pasta) ANTES de agir: ele diz tudo o que pode ser mudado e como.

Pedido da pessoa:
"""
${pedido}
"""

Regras:
- Edite SÓ arquivos desta pasta. Use o menor nível que resolve: primeiro estilo.css, ajustes.json e teclas.json; depois um plugin; por último a interface clonada.
- Plugins novos: escreva em meus-plugins/<id>/ (nunca em plugins/). NÃO tente instalar e **nunca diga que instalou**: diga que criou o plugin em meus-plugins/<id>/ e que a pessoa precisa instalar (o navegador mostra o botão "Revisar e instalar…" e, com a trava de aprovação desligada, que é o padrão, instala direto). Você não sabe qual modo está ativo, e a trava não é sua para mudar.
- Nunca edite plugins.lock.json, AGENTS.md, CLAUDE.md, schema/ nem referencia/.
- Se o pedido exigir algo que o navegador não oferece (veja os limites no AGENTS.md), diga isso com clareza em vez de improvisar.
- Termine com 2 a 4 linhas: o que mudou e onde. Responda em português.`;
}

// O comando do Claude Code, SEM shell e com o minimo: so ler e editar arquivos (nada de Bash), edicao automatica so dentro desta pasta,
// sem sessao salva e sem carregar as configuracoes globais da pessoa. O prompt vai pela entrada padrao (nunca como argumento).
function argvClaude() {
  return ["-p", "--tools", "Read,Edit,Write,Glob,Grep", "--permission-mode", "acceptEdits", "--no-session-persistence", "--setting-sources", "project", "--disable-slash-commands"];
}
// O que a pessoa ve na aprovacao: exatamente o que sera executado.
const comandoVisivel = caminho => `${caminho} ${argvClaude().join(" ")}`;

// Resultado de comparar a foto de antes e a de depois: { rel: sha256 }.
function diffFotos(antes, depois) {
  const a = Object.keys(antes), d = new Set(Object.keys(depois));
  return { adicionados: Object.keys(depois).filter(k => !(k in antes)).sort(), removidos: a.filter(k => !d.has(k)).sort(), alterados: a.filter(k => d.has(k) && antes[k] !== depois[k]).sort() };
}
const mudou = df => df.adicionados.length + df.removidos.length + df.alterados.length > 0;
// Plugins novos que o agente deixou em meus-plugins/<id>/ (so os que ainda nao existiam antes).
function pluginsNovos(diff) {
  const ids = new Set();
  for (const rel of diff.adicionados) { const m = rel.match(/^meus-plugins\/([a-z0-9][a-z0-9-]{1,39})\//); if (m) ids.add(m[1]); }
  return [...ids].sort();
}
// Caminho relativo sempre com "/" e dentro da pasta (para a foto e o desfazer).
function relSeguro(base, abs) { const r = path.relative(base, abs); return r && !r.startsWith("..") && !path.isAbsolute(r) ? r.split(path.sep).join("/") : null; }
module.exports = { CAMADA_USUARIO, IGNORAR, MAX_PEDIDO, validaPedido, montaPrompt, argvClaude, comandoVisivel, diffFotos, mudou, pluginsNovos, relSeguro };
