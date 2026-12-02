// Gera o guia do agente (AGENTS.md) e os JSON Schemas a partir do que o CODIGO aceita: acoes, campos, variaveis e seletores do CSS.
// O app reescreve estes arquivos a cada inicio, entao o guia nunca fica atrasado em relacao ao programa. Funcao pura: testada com `npm test`.
const { TECLA_EMERGENCIA } = require("./url.js");
const { PERMISSOES: PERMS_PLUGIN, API_PLUGIN } = require("./plugins.js");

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

function gerarGuia({ home, acoes, campos, css, versao, atalhosFaltando = [], temInterface = false, apiInterface = 1, pluginsInstalados = [] }) {
  const linhasPerms = Object.entries(PERMS_PLUGIN).map(([k, p]) => `| \`${k}\` | **${p.nivel}** | ${p.texto} |`).join("\n");
  const instal = pluginsInstalados.length ? pluginsInstalados.map(p => `- \`${p.id}\` ${p.versao}: ${p.status === "ok" ? (p.ativo ? "ativo" : "desativado") : p.status.toUpperCase()}`).join("\n") : "- nenhum";
  const faltam = atalhosFaltando.length
    ? "### Atalhos padrão que esta pessoa ainda não tem\n\n| Tecla | Ação |\n|---|---|\n" + atalhosFaltando.map(x => `| \`${x.tecla}\` | \`${x.acao}\` |`).join("\n") + "\n\nPergunte antes de acrescentar; se ela aceitar, adicione ao `teclas.json`."
    : "Esta pessoa já tem um atalho para cada ação padrão.";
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
| \`minhas-instrucoes.md\` | **a pessoa** (ou você, a pedido dela) | preferências que valem sempre | nunca é sobrescrito |
| \`interface/\` | a pessoa | uma cópia da interface que ela mudou (veja "Mudar a interface por inteiro") | ao vivo; nunca é atualizada |
| \`*.reset-<hora>\` | a saída de emergência | cópia do que havia antes de repor o padrão | só leitura |

O estado que muda sozinho (espaços e abas fixas) fica em outra pasta, \`estado.json\` na pasta de dados do aplicativo. **Não o edite com o navegador aberto.**

## Camadas e atualizações: o que é da pessoa nunca é tocado

- **Do programa** (muda a cada atualização): o aplicativo, \`defaults/\` e os arquivos **gerados** desta pasta (\`AGENTS.md\`, \`CLAUDE.md\`, \`schema/\`, \`referencia/\`).
- **Da pessoa** (uma atualização **nunca** apaga, sobrescreve nem reordena): \`ajustes.json\`, \`teclas.json\`, \`estilo.css\`, \`interface/\` (se existir),
  \`minhas-instrucoes.md\` e qualquer arquivo que você criar aqui. Para guardar uma preferência da pessoa, escreva em \`minhas-instrucoes.md\`, e **leia-o** se existir.
- Um campo novo de \`ajustes.json\` introduzido por uma versão nova **vale com o valor padrão sem alterar o arquivo da pessoa**. Atalhos novos **não** são acrescentados
  (ela pode ter removido um de propósito): são listados abaixo para você oferecer.

${faltam}

## Personalizar o visual: cores, imagens, GIFs, SVG e animações

Tudo isto foi **testado** (autoteste "personalizar"). Para o que a pessoa pedir:

- **Cores e formas:** variáveis CSS em \`estilo.css\` (\`--fundo\`, \`--superficie\`, \`--texto\`, \`--cor-destaque\`, \`--raio\`...). Muda ao vivo.
- **Animações:** \`@keyframes\`, \`animation\`, \`transition\` e gradientes em \`estilo.css\` funcionam.
- **SVG e GIF (inclusive animado):** em \`estilo.css\`, **embutidos como \`data:\`**: \`background-image: url("data:image/svg+xml,%3Csvg ...%3E")\` ou \`url(data:image/gif;base64,...)\`. Codifique o arquivo da pessoa em base64 (ou o SVG com %-escapes) e cole no CSS.
- **Não funciona no \`estilo.css\`:** \`url(arquivo.gif)\` ou \`url(file:///...)\`: a interface padrão só aceita imagens \`data:\` (\`img-src data:\` na política de segurança), e o navegador bloqueia o resto. Não prometa isso.
- **Imagem que precisa ficar como arquivo (um logo, um GIF grande):** só **clonando a interface** (veja abaixo). No clone, coloque o arquivo dentro de \`interface/\`, use \`<img src="logo.gif">\` no \`index.html\` e **edite a política de segurança** do \`index.html\` trocando \`img-src data:\` por \`img-src data: file:\`. Sem essa edição o arquivo não carrega (testado). **Nunca** acrescente \`http:\`/\`https:\` nem \`script-src\` de fora: a interface não tem rede e isso quebraria a segurança dela.
- **Logotipo:** a interface padrão não tem um. Se a pessoa pedir, ponha um por CSS (\`data:\`) ou, no clone, um \`<img>\`.
- **Sites (as páginas):** o \`estilo.css\` **não** mexe nelas. Use um **Boost** (CSS por site, só \`data:\` para imagens).
- **Diga à pessoa** o tamanho: um GIF grande em base64 deixa o \`estilo.css\` enorme e a janela mais lenta; prefira SVG ou uma imagem pequena.

## Mudar a interface por inteiro (clonar)

O visual (\`estilo.css\`) e as configurações cobrem a maior parte dos pedidos. Para mudar a **estrutura** (onde ficam as coisas, novos painéis, outro comportamento da barra
lateral), **clone a interface e edite o clone**:

\`\`\`
navegador --clonar-interface        # no repositório: npm run clonar-interface
\`\`\`

Isso copia a interface para \`interface/\` (com \`interface.json\`). **A partir daí ela é da pessoa e nunca é atualizada.** O navegador a recarrega sozinho ao editar. Regras:

- A interface só fala com o navegador pela API \`window.nav\` (lista em \`referencia/nav-api.md\`). Ela **não** muda o motor, as abas nem o armazenamento: isso é do programa.
  Se o pedido exige algo que \`window.nav\` não tem, diga que precisa de uma mudança no programa (ou, no futuro, de um plugin). Não invente chamadas.
- A interface **não busca código na rede**: scripts, estilos e requisições são bloqueados (só imagens http(s), para os ícones dos sites). Não tente contornar isso.
- \`interface.json\` guarda \`api\` (o contrato, hoje **${apiInterface}**) e \`clonadoDe\` (a versão). Se uma atualização mudar a API, o navegador usa a interface padrão,
  **mostra um aviso e mantém a pasta da pessoa intacta**. Compare \`interface/\` com \`referencia/interface/\` (a versão atual) e atualize o clone.
- Voltar ao padrão: renomeie ou apague \`interface/\`, ou use \`${TECLA_EMERGENCIA}\` (o clone vira \`interface.reset-<hora>\`).
- Estado agora: ${temInterface ? "**esta pessoa já tem uma interface clonada**" : "esta pessoa usa a interface padrão"}.

## Aprovação: automática por padrão, com uma trava que é só da pessoa

Por padrão o navegador **não** pede aprovação: plugins que a pessoa instala, boosts e terminais que você propõe valem sem tela de revisão. Na **engrenagem** (Configurações) ela pode ligar **"Pedir minha aprovação"**; então volta a ver e aprovar cada um antes de valerem. Essa escolha fica **fora da sua pasta** e selada: **você não consegue ligá-la nem desligá-la**, e não deve tentar.

- Você não sabe qual modo está ativo. Escreva de um jeito que sirva nos dois ("se o navegador pedir a sua aprovação, confira o comando").
- Mesmo no modo automático: **você não instala plugins, não abre terminais e não aprova nada**. Isso é sempre uma ação da pessoa.
- O modo automático tira a tela de revisão, não a responsabilidade: só proponha o que a pessoa pediu e diga com clareza o que fez.

## Plugins

Um plugin é uma **pasta** (ou repositório git) com um \`plugin.json\`. A pessoa os instala pela barra de comandos ("Instalar plugin…"); **instalar é sempre uma ação dela**; com a trava de aprovação ligada ela passa pela revisão (permissões,
commit, arquivos) e senão vale direto. Em qualquer modo você **não instala nem aprova nada por ela**. Tudo em \`plugins/\` e \`plugins.lock.json\` é da pessoa (camada dela: uma atualização nunca os toca).

Instalados agora:
${instal}

**Para escrever um plugin a pedido da pessoa:** escreva-o em \`meus-plugins/<id>/\` (não em \`plugins/\`, que é só dos instalados) e copie um modelo de \`referencia/exemplos/plugins/\` (\`tema-grafite\` é só CSS; \`atalhos-web\` tem comandos), ajuste, e confira o que ela verá com
\`navegador --revisar-plugin <pasta>\` (somente leitura: não instala nada). Depois peça que ela instale pela barra de comandos. Esquema do manifesto: \`schema/plugin.schema.json\`.

| Permissão | Nível | O que dá |
|---|---|---|
${linhasPerms}

Regras do plugin:

- Declare **só** o que precisa; \`estilo\` exige \`interface.estilo\`, e \`codigo\`/\`comandos\` exigem \`comandos\`. \`paineis\` (até 5: \`{ id, titulo, arquivo }\`, um \`.html\` do plugin) exige \`paineis\`: abre numa **aba isolada, sem rede e sem acesso ao navegador**. Declare \`licenca\` e \`autor\`.
- O código (\`codigo\`) roda **só quando um comando é usado**, num contexto isolado: **sem rede, sem arquivos, sem Node**. Só existe \`plugin.aoComando(fn)\`, \`plugin.mensagem(texto)\`,
  \`plugin.abas.ativa()\`, \`plugin.abas.abrir(url)\` e \`plugin.abas.navegar(url)\` (só \`http(s)\`). O navegador confere cada chamada contra o que a pessoa aprovou.
- O CSS de plugins vem **antes** do \`estilo.css\` dela, que sempre vence.
- **Nunca edite \`plugins.lock.json\` nem os arquivos de um plugin instalado para "consertar" algo:** mudar qualquer arquivo depois da instalação **desliga o plugin** se a trava estiver ligada (no modo automático ele volta a valer sozinho, mas mesmo assim não mexa em plugin instalado: mude a fonte em \`meus-plugins/\` e peça que ela reinstale)
  (é de propósito). Para mudar um plugin, edite a fonte e peça "Atualizar" ou "Revisar".
- Plugins removidos vão para \`plugins/.removidos/\`; nada é apagado.

## Importar dados de outro navegador

A pessoa pode trazer favoritos e histórico do Chrome, Edge, Brave, Firefox ou Arc pela barra de comandos ("Importar de outro navegador…"). Você **não importa por ela**: a importação só acontece quando ela clica em "Importar" depois de ver o que foi achado.

- **Pergunte antes de olhar o perfil de outro navegador.** O histórico e os favoritos são dados pessoais. Só rode o comando abaixo se a pessoa pedir ou concordar, e mostre a ela **só as contagens**, nunca a lista de endereços.
- \`navegador --importar\` lista as fontes que existem (só a existência de pastas; nada é lido). \`navegador --importar chrome\` (ou \`firefox\`, \`edge\`, \`brave\`, ou o caminho completo de um arquivo do Arc) **lê uma cópia e mostra as contagens, sem importar nada**.
- Importa favoritos (a pasta de origem vira um texto usado na busca) e o histórico mais recente (até 5000). **Senhas, extensões, cookies e abas abertas não são importados.** O que a pessoa já tem nunca é apagado.
- **Arc:** o formato não é documentado e não foi verificado; a leitura é tolerante e traz todos os links, como marcadores. O arquivo oficial é \`Arc Data Export.md\` (Arc > Ajustes > Avançado > Exportar dados).
- Se a leitura falhar ("feche o outro navegador", "não entendi o banco"), diga o erro; não tente abrir nem copiar os arquivos do outro navegador por conta própria.

## Pedidos feitos pelo "+" do navegador

A pessoa pode descrever uma mudança direto no navegador (o "+" abre a barra de comandos; escolher **"Pedir ao agente"** ou usar Cmd/Ctrl+Enter). Se você foi chamado assim, a pasta de trabalho é esta e o pedido está entre aspas triplas no início da conversa.

- **Foi tirada uma foto** dos arquivos da pessoa antes de você começar, e ela verá exatamente o que você mudou e poderá **desfazer**. Mesmo assim, mude o mínimo necessário.
- Seu comando só tem as ferramentas de **ler e editar arquivos**: você não roda comandos, e **não instala plugins**. Escreva plugins novos em \`meus-plugins/<id>/\` (**nunca** em \`plugins/\`); depois do seu trabalho o navegador oferece "Revisar e instalar", e quem aprova é a pessoa. **Nunca diga que instalou**: diga que criou o plugin e que ela precisa revisar e instalar; e diga como ela vai usá-lo (por exemplo, "abra o + e digite o nome do comando").
- Os arquivos que você pode mudar: \`ajustes.json\`, \`teclas.json\`, \`estilo.css\`, \`minhas-instrucoes.md\`, \`terminais.json\` (só propostas), \`boosts.json\` (só propostas), \`interface/\` (se ela já clonou) e \`meus-plugins/\`. **Nunca** \`plugins.lock.json\`, \`plugins/\`, \`AGENTS.md\`, \`CLAUDE.md\`, \`schema/\` nem \`referencia/\`.
- Se o pedido exigir algo que o navegador não oferece (bloquear anúncios, mexer no conteúdo das páginas, terminal, extensões do Chrome, painéis com dados externos), **diga isso com clareza** e proponha o que dá para fazer. Não improvise nem finja que fez.
- Feche com 2 a 4 linhas: o que mudou e onde. Responda em português.

## Boosts (estilo por site)

Um **boost** é um CSS que vale só em certos sites. Para criar um, escreva em \`boosts.json\`, nesta pasta: \`{ "boosts": [{ "nome": "Leitura", "sites": ["exemplo.com", "*.wikipedia.org"], "css": "body { max-width: 70ch; margin: auto }" }] }\`. Isso é só uma **proposta**: ela aparece em "Boosts: estilos por site…" e vale **assim que você salvar o arquivo** (modo automático, o padrão). Se a pessoa ligou a trava de aprovação, ela aparece como "Revisar e ligar" e **nada muda no site** até ela ler o CSS e ligar.

- **Só CSS visual e local.** São recusados: \`@import\`, \`url()\` que não seja uma imagem \`data:\`, \`image-set\`, \`@font-face\`, barra invertida (\\), \`expression\`, \`javascript:\`, HTML. Nenhum JavaScript roda na página.
- \`sites\`: de 1 a 10, como \`exemplo.com\` (só ele) ou \`*.exemplo.com\` (os subdomínios, **não** o próprio \`exemplo.com\`: liste os dois se quiser). Sem https://, porta ou caminho. Só vale em páginas http(s).
- Até 20 000 caracteres de CSS por boost e 30 boosts. Propostas inválidas são recusadas com o motivo, na mesma lista.
- **Se você mudar o CSS ou os sites de um boost já ligado**, com a trava ligada ele volta a pedir revisão (o antigo continua como estava até a pessoa decidir); no modo automático a mudança vale na hora. A pessoa pode desligar um boost pela barra de comandos.
- Diga o que o boost faz e em quais sites. Se não souber se a trava está ligada, diga que "se o navegador pedir, ela precisa revisar e ligar". Um boost que esconde partes de um site (avisos, botões) precisa ser dito claramente.

## Terminais (um terminal com IA dentro do navegador)

O navegador abre terminais de verdade em abas (\`+\` > "Novo terminal…"): o shell do sistema, o Claude Code (se estiver instalado) e os que **você propuser** em \`terminais.json\`. **Quem abre é a pessoa, não você.**

- Para sugerir um terminal (por exemplo "um terminal com o Codex"), escreva em \`terminais.json\`, nesta pasta: \`{ "terminais": [{ "nome": "Codex", "comando": "codex", "args": [], "cwd": "~" }] }\`. Isso é só uma **proposta**: ela aparece em "Novo terminal…" e **nada roda** até a pessoa escolher abri-lo (modo automático, o padrão; com a trava de aprovação ligada ela vê o comando exato e aprova antes).
- \`comando\` é um **programa** (nome ou caminho), **nunca uma linha de shell**: sem aspas, \`;\`, \`&\`, \`|\`, \`$\`, \`<\`, \`>\`, \`(\`, \`)\`, \`*\`, \`?\`. Os \`args\` são uma lista, passada ao programa sem interpretação de shell. \`cwd\` é \`~\`, \`~/pasta\` ou um caminho completo.
- Propostas inválidas são recusadas com o motivo (aparecem na mesma lista). No máximo 20 propostas e 8 terminais abertos.
- Com a trava ligada, **se você mudar o comando de uma proposta já aprovada**, ela volta a pedir aprovação. Não tente editar nada fora desta pasta para "aprovar" ou para mexer na trava: ela fica fora da sua pasta e você não consegue mudá-la.
- Um terminal pode fazer **tudo** o que a pessoa faz no computador. Proponha só programas que ela conhece e pediu, e diga na sua resposta o comando exato que propôs.
- Sites e plugins **não** conseguem abrir terminais. Você não abre terminais: só propõe.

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

Sobrescreve o visual. As **variáveis** são a interface estável: prefira mudá-las. Seus valores padrão (de \`referencia/interface/base.css\`):

| Variável | Padrão |
|---|---|
${linhasVars}

\`--cor-espaco\` é trocada pelo navegador conforme o espaço ativo (cada espaço tem a sua cor); para uma cor fixa, defina \`--cor-destaque\`.
Os **seletores** abaixo existem hoje; eles **podem mudar entre versões**, então use CSS livre só quando uma variável não bastar, e leia \`referencia/interface/base.css\` antes:

${seletores.map(s => `\`${s}\``).join(" ")}

### Receitas

- **Mais escuro:** \`:root { --fundo: #08080b; --vidro: rgba(255,255,255,.05); }\`
- **Ajustar só o tema claro:** as variáveis do claro ficam no bloco \`@media (prefers-color-scheme: light)\` de \`referencia/interface/base.css\`; para mudar uma, repita esse bloco no seu \`estilo.css\`.
- **Cor fixa em todos os espaços:** \`body { background: #1b1b22; }\`
- **Página sem cantos arredondados:** \`:root { --raio: 0; }\`
- **Barra lateral mais estreita:** \`:root { --largura-lateral: 210px; }\`
- **Abas no topo:** em \`ajustes.json\`, \`"abas": "topo"\`.

## Referência

- \`referencia/interface/\`: a interface padrão **desta versão** (HTML, CSS e JS), para ver os seletores reais e comparar com um clone.
- \`referencia/nav-api.md\`: as chamadas de \`window.nav\`.
- Nada aqui altera o motor, os sites nem o armazenamento: só a interface.
`;
}
function schemaPlugin() {
  return { $schema: "http://json-schema.org/draft-07/schema#", title: "plugin.json do Navegador", type: "object", required: ["api", "id", "nome", "versao", "permissoes"], additionalProperties: false,
    properties: { api: { const: API_PLUGIN }, id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{1,39}$" }, nome: { type: "string", maxLength: 60 }, versao: { type: "string", pattern: "^\\d+\\.\\d+\\.\\d+" },
      descricao: { type: "string", maxLength: 300 }, autor: { type: "string", maxLength: 80 }, licenca: { type: "string", maxLength: 40 },
      permissoes: { type: "array", maxItems: 10, uniqueItems: true, items: { enum: Object.keys(PERMS_PLUGIN) } },
      estilo: { type: "string", pattern: "\\.css$", description: "exige a permissão interface.estilo" }, codigo: { type: "string", pattern: "\\.js$", description: "exige a permissão comandos" },
      comandos: { type: "array", maxItems: 20, items: { type: "object", required: ["id", "titulo"], properties: { id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$" }, titulo: { type: "string", maxLength: 60 } } } },
      paineis: { type: "array", maxItems: 5, description: "exige a permissão paineis", items: { type: "object", required: ["id", "titulo", "arquivo"], properties: { id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$" }, titulo: { type: "string", maxLength: 60 }, arquivo: { type: "string", pattern: "\\.html$" } } } } } };
}
module.exports = { gerarGuia, leCss, schemaAjustes, schemaTeclas, schemaPlugin, TECLA_EMERGENCIA };
