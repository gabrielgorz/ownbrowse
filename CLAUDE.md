# Instruções para o agente

Este é um navegador em Electron cuja **interface é feita de arquivos**. Quando o usuário pedir "deixa mais escuro", "abas na lateral",
"atalho para X", você muda os arquivos da pasta de configuração do usuário (veja abaixo). A janela se atualiza sozinha em menos de 1 segundo.

## Dois agentes, dois guias

- **Quem usa o navegador** (e pede "deixa mais escuro", "abas no topo") edita a **pasta de configuração do usuário**, `~/.config/navegador`
  (`NAVEGADOR_HOME` muda). O guia dele é o `AGENTS.md` **escrito pelo próprio navegador a cada início** nessa pasta, gerado de `guia.js` a partir do que
  o código aceita (ações, campos, variáveis e seletores do CSS), junto com `schema/` e `referencia/`. **Não escreva esse guia à mão**: mude o código e ele acompanha.
- **Quem desenvolve o navegador** (você, neste repositório) mexe em `main.js`, `shell/`, `url.js`, `guia.js` e nos **padrões** em `defaults/`
  (semeados na pasta do usuário só se o arquivo faltar; nunca sobrescrevem o que ele editou).

**Regras que protegem o usuário (não negociáveis):** nunca escreva em arquivos da pessoa (`ajustes.json`, `teclas.json`, `estilo.css`, `interface/`, `minhas-instrucoes.md`) a partir de uma atualização ou do início do app; `semeia()` só cria o que falta. Campo novo de ajuste: dê `padrao` em `CAMPOS_AJUSTES` (vale em memória). **Ao mudar `window.nav` de forma incompatível, suba `API_INTERFACE` em `camadas.js`**, senão clones de usuários quebram sem aviso. O autoteste simula uma atualização e falha se algo do usuário for tocado.

**Plugins:** uma permissão nova entra em `PERMISSOES` (`plugins.js`), é verificada em `plugin-api` (`pluginhost.js`) e ganha teste de recusa e de aceite; nunca confie no manifesto, só no `plugins.lock.json` aprovado. Mudou o contrato de `window.plugin` ou do manifesto de forma incompatível: suba `API_PLUGIN`. **A interface não pode ter rede** (`requisicaoDaInterface`): ícones e qualquer dado externo passam pelo processo principal. Plugin de exemplo novo vai em `exemplos/plugins/`.

**Importação:** tudo que vem de outro navegador é dado NÃO confiável: passe por `limpaEntrada` (só `http(s)`, tamanhos e quantidades limitados) e escreva o parser como função **pura** em `importar.js`, com teste hostil. Nunca abra o arquivo ORIGINAL com o SQLite: copie para uma pasta temporária e leia a cópia (`importhost.js`). Datas do Chrome passam de 2^53: leia inteiros do `node:sqlite` como `BigInt`. **Testes jamais podem ler dados reais do usuário:** em modo de teste a descoberta de perfis fica desligada (só valem os perfis injetados por `NAVEGADOR_PERFIS`), e o autoteste afirma isso. Se precisar olhar dado real, pergunte antes e mostre só contagens.

**Agente de IA e aprovações:** o que o agente escreve é a camada da pessoa; **o que ele não pode forjar fica FORA da pasta de config** (`chave-de-selo`, `agente.json`, `mudancas/`). Toda aprovação nova (lock de plugins, comando do agente) é **selada** com `selos.js`; nunca grave uma aprovação sem selo nem leia uma sem conferir. O comando do agente nunca usa shell, nunca recebe o pedido como argumento (só pela entrada padrão), nunca inclui `Bash` nem modo que pule permissões. O Claude Code real **não roda em teste**: use o agente de mentira (`NAVEGADOR_AGENTE_FALSO`, só com `--teste`).

**Terminal (node-pty):** perfis vêm de `terminais.json` (que o agente escreve) e são só PROPOSTAS: só abre um perfil **aprovado pela pessoa e selado** (`terminais-aprovados.json` na pasta de dados), por **id**, nunca um comando vindo da interface. O comando é um programa, nunca uma linha de shell, e é iniciado com `exec "$0" "$@"` (argumentos como argv). O `spawn-helper` do node-pty vem sem permissão de execução: `ptyboot.js` a corrige, e o nativo precisa ficar fora do asar (`asarUnpack`). **Nunca encerre o app com um pty vivo** (`encerraTudo()` e esperar; senão SIGABRT). Em teste só existem `/bin/sh` e caminhos completos: nunca o shell nem o Claude Code reais. Na página do xterm, não use `const term` (o preload já cria `window.term`).

**Aprovação:** o padrão é AUTOMÁTICO (sem tela de revisão); a trava "Pedir minha aprovação" (engrenagem) fica em `userData/seguranca.json`, selada, e **nunca** pode ficar em arquivo que o agente escreve. Todo código que decide entre os dois modos usa `automatico()` (main.js). Arquivo ilegível = trava LIGADA. Os testes de revisão/aprovação rodam com `seguranca.define(true)` no início do autoteste; o modo automático tem bloco próprio no fim. O agente nunca instala nem abre terminal, em nenhum modo.

**Fase 6:** `boosts.json` e `terminais.json` são PROPOSTAS do agente (só vale o aprovado e selado, na pasta de dados). Boosts são só CSS (`boosts.js` recusa `@import`, `url()` externo, escapes). Notas e o arquivo de abas ficam em `userData`, fora da pasta do agente; apagar nota MOVE. Painéis de plugin: `paineis` no manifesto, aba `tipo:"painel"` isolada, sem rede e sem preload; abas internas (`tipo` diferente de `pagina`) não dormem, não são arquivadas e não navegam. No selftest, não repita nomes de variável entre blocos (`const` no mesmo escopo).

Ao adicionar uma ação de tecla ou um campo de `ajustes.json`: registre em `url.js` (`ACOES_DESC` / `CAMPOS_AJUSTES`, fonte única), implemente em `main.js`
(`HANDLERS`), atualize `defaults/` se tiver padrão, e rode `npm test` e `npm run selftest`: eles falham se o guia, o validador ou o código divergirem.

Comandos: `npm run check` (confere a config sem abrir janela, código 0/1), `npm run selftest` (usa pasta temporária), `npm run medir`.
Saída de emergência fixa: `Control+Alt+Shift+Escape` repõe o padrão (a config antiga vira `*.reset-<hora>`); nenhuma config a remapeia.

## O que muda código (peça confirmação ao usuário antes)

- Funcionalidade nova (favoritos, painel lateral, histórico) = editar `shell/` (interface) e `main.js` (abas). Rode `npm test` e `npm run selftest`.
- Em `shell/` use só DOM (`createElement`); **nunca `innerHTML`** e nunca afrouxe a CSP do `index.html`.

## Regras de segurança (não negociáveis)

- Conteúdo de site roda **sem Node, sem preload, em sandbox**. Nada da interface vaza para ele. Não mude isso.
- A interface só enxerga `window.nav` (`preload.js`). Cada comando novo é uma linha lá e um `ipcMain.on` em `main.js`, validando a entrada.
- Só `http:`/`https:`/`about:blank` abrem (`url.js`). Nunca permita `file:`, `javascript:` ou `data:`.
- Não use `shell.openExternal` com URL vinda de página, não instale extensão, não desligue `sandbox`/`contextIsolation`/`webSecurity`.
- Sem `git push`.

## Windows

Código sem nada específico de macOS (caminhos com `path`, atalhos `CommandOrControl`). Não foi testado em Windows neste Mac: ao
testar lá, confira atalhos, barra de abas e o retângulo da página (`npm run selftest`).
