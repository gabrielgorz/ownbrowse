// Gera o guia do agente (AGENTS.md) e os JSON Schemas a partir do que o CODIGO aceita: acoes, campos, variaveis e seletores do CSS.
// O app reescreve estes arquivos a cada inicio, entao o guia nunca fica atrasado em relacao ao programa. Funcao pura: testada com `npm test`.
const { TECLA_EMERGENCIA } = require("./url.js");

// Le de base.css as variaveis de :root (com o valor padrao) e os seletores #id/.classe.
function leCss(css) {
  const raiz = (css.match(/:root\s*\{([^}]*)\}/) || [])[1] || "";
  const variaveis = [...raiz.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => ({ nome: m[1], padrao: m[2].trim().replace(/\s*\/\*.*$/, "") }));
  const seletores = new Set();
  for (const regra of css.replace(/\/\*[\s\S]*?\*\//g, "").split("}")) {
    const sel = regra.split("{")[0];
    if (!regra.includes("{") || /^\s*(:root|@|\*|html|body$)/.test(sel)) continue;
    for (const m of sel.matchAll(/[#.][a-zA-Z][\w-]*/g)) seletores.add(m[0]);
  }
  return { variaveis, seletores: [...seletores].sort() };
}

function schemaAjustes(campos) {
  const props = {};
  for (const [k, c] of Object.entries(campos)) {
    props[k] = { type: c.tipo, description: c.desc, default: c.padrao, ...(c.valores ? { enum: c.valores } : {}), ...(c.min !== undefined ? { minimum: c.min, maximum: c.max } : {}) };
  }
  return { $schema: "http://json-schema.org/draft-07/schema#", title: "ajustes.json do Navegador", type: "object", properties: props, required: ["abas", "busca", "inicio"], additionalProperties: true };
}
function schemaTeclas(acoes) {
  return { $schema: "http://json-schema.org/draft-07/schema#", title: "teclas.json do Navegador", type: "object", additionalProperties: { type: "string", enum: Object.keys(acoes) },
    description: "tecla (formato do Electron, ex.: CommandOrControl+T) -> ação" };
}

function gerarGuia({ home, acoes, campos, css, versao }) {
  const { variaveis, seletores } = leCss(css);
  const linhasCampos = Object.entries(campos).map(([k, c]) => `| \`${k}\` | ${c.tipo}${c.valores ? ` (${c.valores.map(v => `\`${v}\``).join(" ou ")})` : ""}${c.min !== undefined ? ` ${c.min}–${c.max}` : ""} | \`${JSON.stringify(c.padrao)}\` | ${c.desc} |`).join("\n");
  const linhasAcoes = Object.entries(acoes).map(([k, d]) => `| \`${k}\` | ${d} |`).join("\n");
  const linhasVars = variaveis.map(v => `| \`${v.nome}\` | \`${v.padrao}\` |`).join("\n");
  return `# Navegador: guia para o agente

<!-- Escrito pelo Navegador a cada início (versão ${versao}). Edições aqui são sobrescritas. -->

Esta pasta é **toda a interface do navegador, como arquivos**: o navegador se redesenha a partir deles enquanto roda. Quando a pessoa pedir algo
("deixa mais escuro", "abas no topo", "atalho para fixar", "outra busca padrão"), você faz editando estes arquivos. Nada na interface padrão é especial.

Pasta de configuração: \`${home}\`

## O que você pode e não pode

Pode: mudar o visual inteiro (CSS), o layout (\`abas\`), a busca e a página inicial, as teclas, o tempo para as abas dormirem.
Não pode (e não tente): mudar o código do navegador por aqui, afrouxar o isolamento dos sites (eles rodam em sandbox, sem Node), abrir \`file:\`,
\`javascript:\` ou \`data:\`, nem instalar extensões. Isso não é configuração.

## Como mudar com segurança

- Edições valem **em cerca de 1 segundo**, sem reiniciar. Se um arquivo estiver inválido, o navegador **mantém a última versão boa** e mostra o
  motivo numa faixa vermelha (e em \`erro.txt\`). **Depois de editar, confira que \`erro.txt\` não existe.**
- Para conferir sem abrir janela: \`navegador --check\` (no repositório: \`npm run check\`). Sai com código 0 se tudo estiver certo e lista os erros.
- **Saída de emergência:** \`${TECLA_EMERGENCIA}\` guarda estes arquivos como \`*.reset-<hora>\` e volta ao padrão. Nenhuma configuração consegue remapeá-la.
- Faça um backup (\`cp ajustes.json ajustes.json.bak\`) antes de uma mudança grande, e **mude uma coisa por vez**.

## Os arquivos

| Arquivo | Quem escreve | O que decide | Quando vale |
|---|---|---|---|
| \`ajustes.json\` | você | layout, busca, início, sono das abas | ao vivo |
| \`teclas.json\` | você | o que cada tecla faz | ao vivo |
| \`estilo.css\` | você | o visual | ao vivo |
| \`AGENTS.md\`, \`CLAUDE.md\`, \`schema/\`, \`referencia/\` | **o navegador**, a cada início | este guia, os esquemas e a referência | não edite: não persiste |
| \`erro.txt\` | o navegador | por que uma edição foi recusada | some quando tudo está certo |
| \`*.reset-<hora>\` | a saída de emergência | cópia do que havia antes de repor o padrão | só leitura |

O estado que muda sozinho (espaços e abas fixas) fica em outra pasta, \`estado.json\` na pasta de dados do aplicativo. **Não o edite com o navegador aberto.**

## \`ajustes.json\`

Esquema: \`schema/ajustes.schema.json\`. Campos:

| Campo | Tipo | Padrão | O que faz |
|---|---|---|---|
${linhasCampos}

## \`teclas.json\`

Um objeto \`{ "Tecla": "ação" }\`. A tecla usa o formato do Electron e **\`CommandOrControl\` vira Cmd no Mac e Ctrl no Windows**: use sempre ele, não \`Cmd\` nem \`Ctrl\` soltos,
para o atalho funcionar nos dois. Esquema: \`schema/teclas.schema.json\`. Ações:

| Ação | O que faz |
|---|---|
${linhasAcoes}

## \`estilo.css\`

Sobrescreve o visual. As **variáveis** são a interface estável: prefira mudá-las. Seus valores padrão (de \`referencia/base.css\`):

| Variável | Padrão |
|---|---|
${linhasVars}

\`--cor-espaco\` é trocada pelo navegador conforme o espaço ativo (cada espaço tem a sua cor); para uma cor fixa, defina \`--cor-destaque\`.
Os **seletores** abaixo existem hoje; eles **podem mudar entre versões**, então use CSS livre só quando uma variável não bastar, e leia \`referencia/base.css\` antes:

${seletores.map(s => `\`${s}\``).join(" ")}

### Receitas

- **Mais escuro:** \`:root { --fundo: #08080b; --vidro: rgba(255,255,255,.05); }\`
- **Ajustar só o tema claro:** as variáveis do claro ficam no bloco \`@media (prefers-color-scheme: light)\` de \`referencia/base.css\`; para mudar uma, repita esse bloco no seu \`estilo.css\`.
- **Cor fixa em todos os espaços:** \`body { background: #1b1b22; }\`
- **Página sem cantos arredondados:** \`:root { --raio: 0; }\`
- **Barra lateral mais estreita:** \`:root { --largura-lateral: 210px; }\`
- **Abas no topo:** em \`ajustes.json\`, \`"abas": "topo"\`.

## Referência

- \`referencia/base.css\` e \`referencia/index.html\`: o CSS e a estrutura da interface, para ver os seletores reais.
- Nada aqui altera o motor, os sites nem o armazenamento: só a interface.
`;
}
module.exports = { gerarGuia, leCss, schemaAjustes, schemaTeclas, TECLA_EMERGENCIA };
