# Arquitetura do Navegador

> Este documento tem duas camadas, sempre marcadas:
> **[HOJE]** existe no código e é coberto por teste. **[PROPOSTA]** é o desenho que queremos discutir com a comunidade; nada dela está implementado.
> Quando algo não foi verificado, está escrito **[A CONFIRMAR]**.

## 1. O que é, e para quem

Um navegador de código aberto, que roda em macOS, Windows e Linux, cuja **interface é feita de arquivos** que o próprio usuário (ou o agente de IA dele)
edita, e que pode ser estendido pela comunidade por **plugins instalados por git**. A inspiração de interface é o Arc (barra lateral, espaços, barra de
comandos); a inspiração de configuração é o Herdr (a interface como arquivos, e um guia que o próprio programa escreve para o agente).

### Princípios

1. **100% offline por padrão.** Sem conta, sem telemetria, sem sincronização na nuvem, sem verificar atualização sozinho. Tudo o que fala com a rede é a navegação do usuário e o que ele ligar.
2. **O usuário manda.** Toda configuração é um arquivo dele, que nenhuma atualização sobrescreve.
3. **Segurança antes de conveniência.** Sites e plugins são código de terceiros e rodam isolados. O que pode ferir o usuário exige permissão declarada e aprovada.
4. **Leve.** O peso do Chromium é inevitável; todo o resto tem orçamento medido (seção 9).
5. **Comunidade primeiro.** Criar, compartilhar e instalar uma melhoria tem de ser trivial, e revisável antes de rodar.

### Fora de escopo (decidido)

Sincronização entre usuários e quadros colaborativos (a parte "nuvem" do Arc); extensões do Chrome (suporte parcial no Electron e superfície de ataque grande);
conta, login ou serviço próprio; IA embutida que envie dados para um servidor do projeto.

## 2. Visão geral

**[HOJE]** Electron (Chromium + Node). Três tipos de processo:

```
┌───────────────────────── processo principal (main.js) ─────────────────────────┐
│  janela · abas · espaços · menu/teclas · config · estado · dormir abas        │
│  única parte com acesso ao sistema (arquivos, janela). Valida TUDO que recebe. │
└──────────┬───────────────────────────────┬────────────────────────────────────┘
           │ IPC (41 canais, ver §4)       │ cria/destrói
┌──────────▼──────────┐          ┌─────────▼─────────┐   ┌───────────────────┐
│ interface (shell/)  │          │ aba 1 (site)      │   │ aba N (site)      │
│ HTML+CSS+JS próprio │          │ sandbox, sem Node │   │ sandbox, sem Node │
│ só enxerga window.nav│         │ sem preload       │   │ sem preload       │
└─────────────────────┘          └───────────────────┘   └───────────────────┘
```

| Arquivo | Papel |
|---|---|
| `main.js` | processo principal: janela, abas, espaços, persistência, vigia da config, autoteste e medição |
| `preload.js` | a **única** ponte entre a interface e o principal (`window.nav`) |
| `url.js` | regras puras e testadas: resolver endereço, esquemas permitidos, validar config e estado; **fonte única** das ações de tecla e dos campos de ajuste |
| `guia.js` | gera o guia do agente a partir de `url.js` e do CSS |
| `historico.js`, `downloads.js`, `permissoes.js`, `marcadores.js`, `favicon.js` | regras puras testadas: histórico, nome seguro de arquivo baixado, permissões de sites, marcadores, tipo e tamanho de ícone |
| `agente.js` · `agentehost.js` · `selos.js` | pedir mudança ao agente: regras puras (pedido, prompt, comando, diff) · aprovação, foto, execução e desfazer · selos HMAC das aprovações |
| `importar.js` · `importhost.js` | importação: regras puras de formato, limpeza e fusão · descoberta de perfis, cópia segura e leitura de SQLite |
| `plugins.js` · `pluginhost.js` · `plugin-preload.js` · `exemplos/` | plugins: regras puras (manifesto, permissões, caminhos, origem, hash, diff, lock) · quarentena, instalação e execução isolada · a única ponte do plugin (`window.plugin`) · plugins modelo |
| `shell/` | a interface (HTML, CSS, JS sem framework, sem `innerHTML`) |
| `defaults/` | a configuração padrão, semeada na pasta do usuário só se faltar |

Cada aba é uma `WebContentsView`. A página dela é desenhada pelo processo principal **por cima** de um retângulo (`#conteudo`) que a interface mede e informa
(`area`). Consequência técnica importante: uma view nativa cobre qualquer coisa da interface, então a **barra de comandos esconde a página** enquanto está aberta.

## 3. Dados e onde ficam

**[HOJE]**

| O quê | Onde | Quem escreve | Observação |
|---|---|---|---|
| `ajustes.json`, `teclas.json`, `estilo.css` | `~/.config/navegador` (`NAVEGADOR_HOME` muda) | usuário ou agente | valem ao vivo (<1 s); inválido = mantém a última versão boa e mostra o erro |
| `AGENTS.md`, `CLAUDE.md`, `schema/`, `referencia/` | mesma pasta | **o navegador**, a cada início | gerados do código, nunca ficam desatualizados |
| `meus-plugins/` | mesma pasta de config | a pessoa (ou o agente, a pedido dela) | plugins escritos e **ainda não instalados**; nunca executados |
| `agente.json`, `chave-de-selo`, `mudancas/` | pasta de dados do app (**fora** da pasta em que o agente escreve) | o navegador | aprovação selada do comando do agente, a chave dos selos (0600) e as fotos antes/depois de cada pedido (guarda as 20 últimas) |
| `plugins/`, `plugins.lock.json` | mesma pasta de config | o navegador, **a pedido da pessoa** | camada dela: instalados só com a aprovação dela; adulterar desliga o plugin (§6.5) |
| `favicons/` | pasta de dados do app | o navegador | ícones dos sites em cache; buscados pelo **processo principal**, não pela interface; poda após 60 dias |
| `interface/`, `minhas-instrucoes.md` | mesma pasta de config | **a pessoa** | camada dela (§5.1): nunca tocados por atualização |
| `estado.json` (espaços e abas fixas) | pasta de dados do app | o navegador | lido com limpeza defensiva (`limpaEstado`): cor, esquema e tamanho validados |
| `historico.jsonl` | pasta de dados do app | o navegador | só neste computador; `ajustes.historico: false` para de registrar; "Limpar o histórico" na barra de comandos apaga |
| cookies, cache | pasta de dados do app (Chromium) | Chromium | **uma sessão por espaço** (`persist:espaco-<id>`), como perfis separados; `sessao_por_espaco: false` junta todas. **[A CONFIRMAR]** que a sessão persiste entre aberturas do app (o teste cobre o isolamento entre espaços, não a persistência) |
| `permissoes.json` | pasta de dados do app | o navegador | decisões "lembrar" por site; lido com limpeza (`limpaPermissoes`) |
| `marcadores.json` | pasta de dados do app | o navegador | marcadores globais (não por espaço), com `pasta` opcional (vinda de uma importação); gravado por arquivo temporário + renomear, para nunca ficar pela metade |
| downloads | pasta Downloads do sistema | o navegador | o nome do arquivo vem do site e é sanitizado (nunca sai da pasta); sem janela de pergunta |

`estado.json` tem campo `versao` (hoje 1). Arquivo de uma versão **mais nova** que o app é guardado de lado (`estado.json.versao-futura-<hora>`) em vez de lido ou sobrescrito.

Lacunas conhecidas: não há impressão, janela anônima, nem pastas de marcadores; não há importação de marcadores (fase 4).

## 4. Fronteiras de confiança

**[HOJE]** Quatro níveis, do mais confiável ao menos:

| Nível | Quem | Pode | Não pode |
|---|---|---|---|
| 1. Processo principal | o código do navegador | tudo | — |
| 2. Interface (`shell/`) | código do navegador | chamar os 41 canais de `window.nav` | Node, arquivos, **rede nenhuma** (ícones chegam prontos do principal), navegar para fora |
| 3. Config do usuário | o usuário e o agente dele | mudar valores validados | executar código |
| 4. Sites | qualquer um | rodar JS na página | Node, a interface, esquemas `file:`/`javascript:`/`data:` |

Medidas já em vigor e testadas: `sandbox`, `contextIsolation`, `nodeIntegration: false` em todo conteúdo; CSP na interface (`default-src 'none'`); a interface nunca navega
nem abre janela; `will-navigate` e `window.open` filtrados por `permitida()` (só `http:`/`https:`); a interface troca DOM, nunca `innerHTML`.

Os 41 canais de IPC (`pronto`, `area`, `nova-aba`, `fechar-aba`, `ativar-aba`, `mover-aba`, `fixar`, `espaco-ativar`, `espaco-criar`, `historico`, `historico-limpar`,
`download-mostrar`, `download-cancelar`, `busca-pagina`, `busca-pagina-fim`, `permissao-responder`, `permissoes-site`, `permissao-revogar`, `marcadores`, `marcador-alternar`,
`paleta`, `dividir`, `sair-divisao`, `abrir`, `acao`, e os de plugins: `plugin-instalar`, `plugin-decidir`, `plugin-listar`, `plugin-comandos`, `plugin-acao`, `plugin-executar-comando`, e os de importação: `importar-fontes`, `importar-ler`, `importar-aplicar`, `importar-descartar`, e os do agente: `agente-estado`, `agente-preparar`, `agente-aprovar`, `agente-pedir`, `agente-cancelar`, `agente-desfazer`) recebem dado não confiável e **validam no principal**: `abrir` passa por `resolve()`, `acao` aceita uma lista fixa,
`download-mostrar` só age sobre um download que o próprio app criou, a busca limita o tamanho do texto, e `marcador-alternar`, `permissao-revogar` e `permissoes-site` agem sempre
sobre a **aba ativa** (a interface não escolhe qual site); `plugin-decidir` só instala o que passou pela quarentena e só com `aceitar === true`; `importar-ler` só aceita uma fonte que foi **descoberta** (por id) ou um arquivo `.md`/`.json` de caminho completo, e `importar-aplicar` só grava com `marcadores === true` e/ou `historico === true`; `agente-pedir` valida o pedido (1 a 2000 caracteres, sem controle), só roda com aprovação **selada** válida e **um pedido por vez**, e `agente-desfazer` só aceita o id de uma foto que o próprio app tirou (`/^\d{10,16}$/`). Há ainda 2 canais **do lado do plugin** (`plugin-api` e `plugin-erro`), de nível de confiança menor, em que cada chamada é conferida contra as permissões aprovadas (§6). **Regra para novos comandos:** uma linha em `preload.js`, um handler em `main.js` que valida a entrada, e um teste.

**Permissões de sites** (câmera, microfone, localização, notificações): o Electron **aprova tudo** se ninguém tratar o pedido, então o navegador decide em três níveis
(`permissoes.js`): o que não expõe a pessoa é liberado (`fullscreen`, `clipboard-sanitized-write`, `pointerLock`); o que ela pode decidir (câmera/microfone, localização, notificações,
leitura da área de transferência, MIDI) **vira um pedido na barra lateral**, com "Lembrar para este site", fila de até 5 e cancelamento se a aba fechar; **todo o resto é negado calado**.
A decisão lembrada fica por origem em `permissoes.json`, e "Revogar as permissões de <site>" na barra de comandos a apaga. **Não testado:** câmera e microfone de verdade
(dependem de hardware e da permissão do sistema operacional); o teste cobre o fluxo com notificações. O instalador do macOS declara os textos de uso de câmera e microfone.

**Tecla de emergência:** `Control+Alt+Shift+Escape` guarda a config atual (`*.reset-<hora>`) e volta ao padrão. É fixa: o validador recusa remapeá-la.

## 5. Configuração como produto, e o guia do agente

**[HOJE]** O usuário muda o navegador pedindo ao agente dele ("deixa mais escuro", "abas no topo"). O que torna isso confiável:

- Todo campo e toda ação têm **fonte única** em `url.js` (`CAMPOS_AJUSTES`, `ACOES_DESC`). O validador, o guia e os JSON Schemas leem dali. Os testes falham se divergirem.
- O guia (`AGENTS.md`) é regenerado a cada início: ações, campos, variáveis do CSS com valor padrão, seletores, receitas, regras de segurança e a saída de emergência.
- `navegador --check` valida sem abrir janela (código 0/1) e `erro.txt` mostra por que uma edição foi recusada.
- As **variáveis** do CSS são a interface estável. Os **seletores podem mudar** entre versões, e o guia avisa.

Regra para contribuir: ao adicionar ação ou campo, registrar em `url.js`, implementar em `main.js` e rodar `npm test` + `npm run selftest`.

### 5.1 Camadas e política de atualização **[HOJE]**

A premissa do projeto: **a pessoa (ou a IA dela) pode mudar qualquer coisa do navegador, e uma atualização nunca desfaz isso.** O modelo é o do Herdr: o que vem de fábrica é do
programa; o que a pessoa cria ou **clona é dela e nunca é atualizado**.

| Camada | O que é | Uma atualização pode… |
|---|---|---|
| **Do programa** | o aplicativo, `defaults/`, os arquivos **gerados** da pasta de config (`AGENTS.md`, `CLAUDE.md`, `schema/`, `referencia/`) | substituir |
| **Da pessoa** | `ajustes.json`, `teclas.json`, `estilo.css`, `interface/` (clone), `minhas-instrucoes.md`, e tudo que ela criar na pasta | **nunca** apagar, sobrescrever nem reordenar |

Garantias, cada uma coberta por teste:

- **Semear só o que falta:** o padrão nunca sobrescreve um arquivo existente.
- **Ajuste novo, sem reescrever:** uma versão que introduz um campo faz o campo valer **com o padrão em memória**; o arquivo da pessoa fica byte a byte igual.
- **Atalhos novos não são impostos:** ela pode ter removido um de propósito. O guia os **lista** ("Atalhos padrão que esta pessoa ainda não tem") para o agente oferecer.
- **`minhas-instrucoes.md`:** preferências que valem sempre; o guia manda ler, e nada o sobrescreve.
- **Emergência sem perda:** `Control+Alt+Shift+Escape` move a config e o clone para `*.reset-<hora>`; nada é apagado.

**Interface clonável.** Cores e layout cobrem a maior parte dos pedidos. Para mudar a **estrutura**: `navegador --clonar-interface` copia a interface para `interface/` com um
`interface.json` (`api` e `clonadoDe`). A partir daí o clone é da pessoa, recarrega sozinho ao editar, e **nunca é atualizado**. A interface só fala com o programa por `window.nav`
(lista gerada em `referencia/nav-api.md`) e continua sandboxed.

- **Contrato (`API_INTERFACE`):** quando uma atualização mudar o `window.nav`, o número sobe. Um clone de outra API **não é carregado**: o navegador usa a interface padrão, mostra um
  aviso e **mantém a pasta da pessoa intacta**; ela compara `interface/` com `referencia/interface/` (a versão atual) e atualiza o clone.
- **A interface nunca busca código na rede**, mesmo que um clone remova a CSP: scripts, estilos e requisições são cancelados pelo processo principal; só imagens http(s) (favicons) passam.
- **Fronteira:** a interface muda o que se **vê e como se interage**; abas, sessões, armazenamento e o motor são do programa. Um pedido que precise de um comando que `window.nav`
  não tem exige uma mudança no programa, e depois da fase 3, um plugin.

Regra para contribuir: ao adicionar ação ou campo, registrar em `url.js`, implementar em `main.js` e rodar `npm test` e `npm run selftest`. **Ao mudar `window.nav` (`preload.js`) de
forma incompatível, subir `API_INTERFACE` em `camadas.js` e dizer na nota de versão.**

### 5.2 Pedir uma mudança ao agente, pelo "+" **[HOJE, v0]**

O "+" abre a barra de comandos; ao digitar um texto aparece **"Pedir ao agente: «…»"** (ou Cmd/Ctrl+Enter para pedir direto). A pessoa descreve o que quer diferente e o navegador pede ao agente de IA **dela** que faça a mudança nos arquivos da camada dela (§5.1).

**O que acontece, em ordem**
1. **Aprovação do comando exato (só na primeira vez):** o navegador acha o `claude` (no `PATH` ou, se o app foi aberto pelo Finder, perguntando ao shell de login) e mostra o comando completo e o que ele poderá fazer. Só vale depois do "Aprovar".
2. **Foto antes:** copia a camada da pessoa (`ajustes`, `teclas`, `estilo.css`, `minhas-instrucoes.md`, `interface/`, `plugins/`, `meus-plugins/`) para a **pasta de dados do app, fora da pasta em que o agente escreve**.
3. **Execução:** `claude -p --tools Read,Edit,Write,Glob,Grep --permission-mode acceptEdits --no-session-persistence --setting-sources project --disable-slash-commands`, na pasta de configuração, **sem shell**, com o pedido e as regras pela **entrada padrão** (nunca como argumento). Sem `Bash`: o agente **não roda comandos**. Limite de 5 minutos e botão Cancelar.
4. **Resultado:** o que o agente disse e **o diff arquivo a arquivo** (novos, alterados, removidos). A mudança já vale ao vivo (recarga automática).
5. **Manter ou Desfazer:** Desfazer devolve a camada ao que era e move para `removidos-no-desfazer/` o que o agente criou: **nada é apagado**. Esc nunca desfaz.

**Plugin criado pelo agente:** ele escreve em `meus-plugins/<id>/` (nunca em `plugins/`), e o navegador oferece "Revisar e instalar", que cai na **mesma revisão humana** do §6.5. O agente não instala nada.

**Aprovações seladas (correção de um furo que este recurso tornou concreto).** O `plugins.lock.json` fica na pasta em que o agente escreve. Sem proteção, um agente enganado poderia editar um plugin, **recalcular o hash e reescrever o lock**, e a "aprovação" passaria. Agora o lock e a aprovação do agente
levam um **selo HMAC** cuja chave fica em `chave-de-selo` (modo 0600), **na pasta de dados do app, fora da pasta que o agente escreve**. Lock sem selo válido = **todos os plugins desligados** até serem revisados de novo, e aprovar um plugin **não abençoa os outros** de um lock não confiável. Coberto por teste (hash recalculado + permissão acrescentada + selo apagado).

**Limites honestos**
- **O Claude Code real não roda no autoteste:** ele é provado com um agente de mentira (um script que edita arquivos). **Verificado em uso real, numa única sessão no macOS (2026-12-01, Claude Code 2.1.293; relato da pessoa e conferência dos arquivos que o navegador guarda):**
  - a aprovação foi selada com o comando exato;
  - pedidos de estilo terminaram (código 0) alterando **só o `estilo.css`**, e um pedido seguinte **substituiu** a regra anterior em vez de empilhar outra;
  - **cancelar** matou o agente de verdade (código 143), sem mudanças;
  - o **Desfazer** devolveu o arquivo ao que era (`desfeito: true`);
  - um pedido de plugin gerou os arquivos em `meus-plugins/<id>/` e **a pessoa o revisou e o instalou pelo painel**, com o lock selado e as permissões aprovadas;
  - os arquivos gerados (`AGENTS.md`, `schema/`, `referencia/`) não foram tocados.
  **O uso real também achou dois defeitos que o autoteste não pegava**, ambos corrigidos: cancelar mostrava "[Agente] undefined" (o teste só cancelava pela API, nunca pela tela), e o aviso de instalação dizia só "instalado", sem dizer o quê, como usar nem onde (agora diz o nome, os comandos, a pasta e como remover).
  **Ainda não exercitado com o Claude Code real:** a execução do plugin instalado (o comando "Abrir o Hacker News" foi instalado, mas não consta que foi usado), e um pedido que o agente **recuse** por exigir algo que o navegador não tem. Uma sessão de uma pessoa não é prova de que sempre funciona.
- **O confinamento a esta pasta é do Claude Code**, não nosso: `acceptEdits` só aceita edição dentro da pasta de trabalho, e `--tools` tira o `Bash`. Se isso falhar, a foto e o desfazer só cobrem a camada da pessoa, **não o resto do computador**.
- O selo protege contra um agente **confinado à pasta de config**. Um agente com acesso total ao computador lê a chave, e nenhum selo o impede.
- Só o **Claude Code** (o que consigo verificar). Outros agentes não foram testados e **não há como apontar um comando arbitrário** sem passar pela aprovação.
- Gasta o uso da conta do Claude da pessoa e leva de ~10 a 60 s. Não há andamento detalhado (só um contador).
- Só cobre os níveis 1 a 3 (configuração, plugin, interface clonada). Não acrescenta capacidades que o programa não tem.
- No Windows só aceita `claude.exe` (um `.cmd` exigiria um shell). Nunca rodou em Windows nem em Linux.

## 6. Plugins **[HOJE, v0]**

Esta é a decisão mais arriscada do projeto: plugin de terceiro num navegador vê o que a pessoa abre. O desenho parte de **código não confiável, isolado por padrão, com permissões
declaradas, aprovadas por uma pessoa e travadas num hash**. A versão 0 cobre **temas e comandos**; o resto continua proposta (marcado).

| Já existe e tem teste | Ainda não existe |
|---|---|
| manifesto validado, permissões, quarentena, revisão, lock com hash | painéis na barra lateral, "boosts" por site (`paginas.*`), permissão `terminal` e `rede:<host>` |
| instalar por pasta ou por git (https), atualizar, remover, revisar | lista curada para descobrir plugins; assinatura; orçamento de CPU/memória |
| temas (CSS) e comandos (JS isolado, sem rede) | `brew`/loja de plugins; plugins que mexem em páginas |
| adulteração desliga o plugin até a pessoa revisar | |

### 6.1 O que é um plugin

Uma pasta (ou repositório git) com um `plugin.json` na raiz. Os modelos estão em `exemplos/plugins/` (`tema-grafite`, só CSS; `atalhos-web`, comandos) e, instalado o app, em `referencia/exemplos/`.

```json
{ "api": 0, "id": "atalhos-web", "nome": "Atalhos Web", "versao": "1.0.0", "descricao": "…", "autor": "…", "licenca": "MIT",
  "permissoes": ["comandos", "abas.ler", "abas.controlar"], "codigo": "comandos.js",
  "comandos": [{ "id": "abrir-hn", "titulo": "Abrir o Hacker News" }] }
```

`api` é a versão do contrato dos plugins (hoje 0); o navegador recusa a que não conhece. O validador (`plugins.js`) **descarta campos desconhecidos**, recusa permissão desconhecida, exige coerência
(`estilo` pede `interface.estilo`; `codigo` e `comandos` pedem `comandos`, e um não existe sem o outro) e só aceita caminhos simples dentro da pasta (sem `..`, sem barra inicial, sem `.git`).

### 6.2 Tipos

| Tipo | O que faz | Estado |
|---|---|---|
| **Tema** | CSS para a interface, **antes** do `estilo.css` da pessoa (o dela sempre vence) | HOJE |
| **Comando** | itens na barra de comandos; o código roda **só quando o comando é usado** | HOJE |
| Painel · Boost por site · Terminal | uma área na lateral · CSS/JS dentro das páginas · terminais (§8) | PROPOSTA |

### 6.3 Permissões

Fonte única em `plugins.js` (a revisão, o guia e o JSON Schema leem de lá). Cada chamada do plugin é conferida pelo processo principal contra o que a pessoa **aprovou**, e nunca contra o manifesto.

| Permissão | Dá acesso a | Nível |
|---|---|---|
| `comandos` | itens na barra de comandos e código isolado (sem rede, sem arquivos) quando usados | baixo |
| `abas.ler` | título e endereço da aba ativa | médio |
| `abas.controlar` | abrir páginas em abas novas e levar a aba atual a outro endereço (só `http(s)`) | médio |
| `interface.estilo` | mudar a aparência de **toda** a interface, **inclusive esconder ou disfarçar avisos e botões** | **alto** |

`interface.estilo` é **alto** de propósito: um CSS pode redesenhar o botão "Permitir" de um pedido de câmera para parecer outra coisa (ver §6.7). Sem permissão, a chamada é recusada **e a pessoa é avisada**
("[Plugin] tentou usar X, que você não aprovou"). **[PROPOSTA]:** `rede:<host>`, `paginas.css:<host>` e `paginas.js:<host>` (alto), `terminal` (crítico).

### 6.4 Execução isolada

O código de um comando roda numa página própria e invisível (uma `WebContentsView` que nunca entra na janela), com partição **em memória** por plugin, em sandbox, **sem Node**. O processo principal cancela **toda requisição
que não seja `data:`, `blob:` ou `devtools:`** (nenhuma rede), nega qualquer permissão de página, bloqueia navegação e janelas novas. A única ponte é `window.plugin`: `aoComando(fn)`, `mensagem(texto)`,
`abas.ativa()`, `abas.abrir(url)`, `abas.navegar(url)`. A mensagem aparece **sempre com o nome do plugin na frente** (um plugin não se passa pelo navegador). O contexto nasce no primeiro uso e é **destruído após 60 s ocioso**.

### 6.5 Instalação, quarentena, lock, atualização

1. **Origem:** uma pasta do computador (caminho completo) ou um endereço **https** de git. Recusados: `http`, `ssh`, `git://`, `file:`, `ext::`, usuário/senha na URL, e qualquer texto que comece com `-`.
2. **Git** (o do sistema; se faltar, o erro diz isso): `--depth 1 --no-tags --template=` e `--` antes da URL, `GIT_ALLOW_PROTOCOL=https`, `protocol.allow=never`, sem perguntas no terminal, sem submódulos.
   O `.git` **nunca** é copiado e o **commit exato** é registrado.
3. **Quarentena** numa pasta temporária: recusa link simbólico, arquivo que não é comum, mais de 200 arquivos ou 5 MB. Nada é executado. A quarentena some ao decidir (ou em 10 min).
4. **Revisão pela pessoa:** barra de comandos > "Instalar plugin…" > colar > painel com autor, licença, origem, commit, arquivos, **cada permissão com o nível** e, numa atualização, o **diff** (arquivos novos, alterados, removidos e
   **permissões novas** em destaque). `navegador --revisar-plugin <origem>` mostra o mesmo em texto e **nunca instala** (um agente pode usá-lo para mostrar o plugin que escreveu).
5. **Aprovação:** copia para `plugins/<id>` e grava em `plugins.lock.json` o hash do conteúdo, o hash de **cada arquivo**, o commit e as permissões aprovadas (gravação por arquivo temporário e renomear).
6. **Adulteração:** o hash é conferido a cada início e a cada mudança em `plugins/`. Um arquivo diferente do aprovado **desliga o plugin** (status "alterado": sem tema, sem comandos) até a pessoa revisar o diff e aprovar de novo.
7. **Atualizar** nunca é automático: baixa de novo da origem registrada, mostra o diff e **pede aprovação**. Recusar não muda nada. A versão antiga vai para `plugins/.removidos/`.
8. **Remover** move para `plugins/.removidos/` (**nada é apagado**) e tira do lock.

A pasta `plugins/` e o `plugins.lock.json` são **da pessoa** (§5.1): uma atualização do app não os toca (coberto por teste).

### 6.6 Descoberta, sem servidor **[PROPOSTA]**

Não há loja nem registro central (princípio 1). Proposta: um repositório git público com uma **lista curada** (nome, link, hash revisado), consultada só se a pessoa ligar a opção, e um tópico no GitHub.
Hoje, plugins se compartilham passando o endereço do repositório.

### 6.7 Limites honestos

- **Um tema pode enganar a pessoa.** CSS não tem sandbox: um plugin com `interface.estilo` pode esconder ou disfarçar qualquer aviso da interface, inclusive o pedido de permissão de um site. Por isso a permissão é **alta**, vem em destaque na
  revisão e **não há aprovação automática**. A mitigação é a revisão, não a técnica. O que a técnica impede: a interface **não tem rede** (ícones chegam prontos do processo principal), então um CSS **não consegue vazar** quais sites você abre.
- **Commit travado não prova que o código é bom.** Prova que é o que você revisou. Não há assinatura nem revisão por terceiros.
- **O `git` do sistema roda no seu computador** para baixar código de terceiros. As travas acima reduzem o risco, mas é um programa nativo: mantenha-o atualizado.
- `abas.controlar` pode abrir muitas abas ou levar a aba atual a uma página de phishing (você vê o endereço, mas é risco **médio**). Não há limite de taxa para `mensagem`.
- Plugins são código **não auditado**. Um com `paginas.js` ou `terminal` (futuro) seria tão poderoso quanto instalar um programa, e o texto da revisão deve dizer isso.
- **Nunca rodou em Windows nem em Linux** (caminhos e o `execFile` do git ficaram sem teste ali). Clones antigos da interface (§5.1) **não têm o painel de revisão**: instalam pelo comando `--revisar-plugin` + a interface padrão, ou atualize o clone.

## 7. Importar de outros navegadores **[HOJE, v0]**

A pessoa escolhe de onde importar pela barra de comandos ("Importar de outro navegador…"), vê **o que foi achado** e decide o que entra. Nada é importado sem o OK dela, e **nada é alterado no outro navegador**.

| De | O que importa | Estado |
|---|---|---|
| Chrome, Chromium, Edge, Brave | favoritos (com a pasta de origem) e o histórico mais recente | HOJE, testado com perfis **sintéticos**; **nunca rodou num perfil real** |
| Firefox | favoritos (com a pasta; as etiquetas não repetem) e o histórico mais recente | HOJE, mesmo teste sintético |
| Arc | todos os links achados em `Arc Data Export.md` ou `StorableSidebar.json`, **como marcadores**, sem espaços nem a distinção entre fixada e não fixada | HOJE, **tolerante e não verificado contra um arquivo real do Arc** |
| Senhas | **não importa** | decisão: dependem do cofre do sistema; ler o cofre de outro programa não faz parte do projeto |

**Como lê, sem tocar na origem.** O arquivo original **nunca é aberto pelo SQLite**: o navegador copia o banco (e o `-wal`) para uma pasta temporária própria, lê a cópia com `PRAGMA query_only` e apaga a cópia. Abrir o original criaria `-wal`/`-shm` ao lado dele e
poderia travar o navegador de origem. O teste confere que a pasta de origem fica **byte a byte igual** (conteúdo e datas), que nenhum arquivo novo aparece nela e que nenhuma cópia temporária sobra. Se o arquivo estiver em uso (o Windows trava o do Chrome aberto),
o erro diz "feche o outro navegador".

**Dado de fora é dado não confiável** (`importar.js`, regras puras testadas): só entra `http(s)`; `javascript:`, `file:`, `data:` e `chrome://` são descartados; título, URL e pasta têm tamanho máximo; no máximo 5000 itens por tipo; profundidade e aninhamento limitados (um arquivo hostil não estoura a pilha);
datas absurdas viram "desconhecida"; a tela de revisão mostra só **título e domínio**, nunca a URL inteira (que pode ter um token).

**Fusão sem perder nada:** o que você já tem **fica como está e na mesma ordem**; só entra o endereço que ainda não existe. Importar duas vezes não duplica (o teste confere). O histórico guarda as **5000 páginas mais recentes**, então páginas importadas mais antigas que isso são cortadas, e o aviso conta só o que sobrou.

**Como a pessoa pede:** "Importar de outro navegador…" lista os perfis que existem (só a existência de pastas, nada é lido), ler uma fonte mostra a revisão (favoritos, histórico, amostra, avisos) com caixas para escolher o que importar, e só "Importar" grava.
`navegador --importar [chrome|firefox|edge|brave|<arquivo do Arc>]` **só mostra o que acharia, nunca importa**.

**Limites honestos:**
- **Nunca foi executado contra um perfil real.** Os formatos do Chrome e do Firefox são os que conheço e foram reproduzidos em fixtures; se a versão real de algum for diferente, a leitura falha com um aviso e **não corrompe nada**. Quem puder, rode `navegador --importar chrome` (só conta) e relate.
- O bug mais instrutivo veio de uma fixture realista: o Chrome guarda datas como `13351910400000000` (1,3 × 10¹⁶), **maior que o maior inteiro exato do JavaScript**, e o `node:sqlite` recusa devolvê-lo como número. Sem a correção (ler como `BigInt`), **toda importação de histórico de um Chrome real falharia**.
- **Arc:** a página oficial não pôde ser lida (403) e as ferramentas de terceiros divergem sobre o formato interno, que não é documentado e muda entre versões. Por isso a leitura é tolerante e traz **todos** os links, inclusive abas não fixadas. O Arc para de funcionar em 22/12/2026 (segundo as fontes consultadas).
- Os marcadores não têm pastas aninhadas: a pasta de origem vira um texto ("Barra de favoritos / Trabalho"), usado na busca. Abas fixas e espaços do Arc não são recriados.
- Sem importar senhas, extensões, cookies, sessões nem abas abertas. Não testado em Windows nem em Linux (caminhos dos perfis e o arquivo em uso).

## 8. Terminal com IA **[HOJE v0]**

> As regras de aprovação desta seção e das seguintes (revisão, selo, "mudou") valem com a trava **"Pedir minha aprovação"** ligada; por padrão o navegador é automático (§8.0, logo abaixo).

Um terminal de verdade (pty, `node-pty` + xterm.js) em uma aba, em que a pessoa roda **qualquer** programa, inclusive uma CLI de IA. Barra de comandos → **"Novo terminal…"**.

- **Perfis:** o shell do sistema, o Claude Code (se instalado) e os propostos em `terminais.json`. O navegador não conhece IA nenhuma. `terminais.json` está na pasta que o agente escreve, então é **só proposta**: nada roda até a pessoa ver o **comando exato** e aprovar.
- **A aprovação é selada** (HMAC, chave fora da pasta de config) em `terminais-aprovados.json` na pasta de dados. Mudar o comando proposto depois exige aprovar de novo; editar o arquivo de aprovação o invalida. A interface abre por **id** de perfil aprovado, nunca por comando.
- **O comando é um programa, não uma linha de shell** (sem aspas, `;`, `|`, `$`…). Em macOS/Linux inicia por `$SHELL -l -i -c 'exec "$0" "$@"'` só para herdar o PATH (app aberto pelo Finder), com os argumentos como argv.
- **Só a interface abre terminal, por ação da pessoa.** Sites e plugins não conseguem. A página do xterm é local, sem rede e sem links/área de transferência por escape; o título pedido pelo programa não é usado.
- Limites: 8 terminais abertos; a aba nunca dorme; não persiste ao reiniciar; fechar com o programa vivo pede 2 pressões em 3 s; ao sair, os programas são encerrados e **esperados** (sair com pty vivo derruba o app).
- No Windows/Linux, com um terminal em foco o menu fica sem atalhos Ctrl (o terminal precisa de Ctrl+R/L/D/W); a tecla de emergência continua valendo.
- **Verificado:** macOS arm64: autoteste, app empacotado (`--probar-pty`) e o Claude Code real, aberto por `npm start` e pelo app empacotado via `open` (PATH mínimo do launchd: o shell de login achou o `claude` do nvm; só confirmei que o pty abriu, não a tela desse app). **Windows (ConPTY, prebuild) e Linux (compila no `npm ci`) não foram testados:** o CI roda `--probar-pty` nos três.
- **[PROPOSTA]** permissão `terminal` para plugins (crítica): não implementada, plugins não abrem terminais.

### 8.0 Aprovação: automática por padrão, com uma trava que é da pessoa **[HOJE v0]**

Decisão do projeto: por padrão **não há tela de aprovação** para plugins que a pessoa instala, boosts e terminais que o agente propõe. A engrenagem (Configurações) tem **"Pedir minha aprovação"**: ligada, tudo o que está descrito abaixo (revisão, selo, "mudou", plugin editado desliga) volta a valer.

- **A trava é selada** (HMAC, chave fora da pasta do agente) em `userData/seguranca.json`. Arquivo ausente = automático; **arquivo ilegível ou com selo falso = trava ligada** (lado seguro). O agente, que escreve na pasta de config, **não consegue** ligá-la nem desligá-la (testado).
- **O que o modo automático muda:** plugin instalado vale sem a tela de revisão (o aviso diz o que foi instalado); plugin **editado depois** volta a valer sozinho; boost proposto vale assim que o `boosts.json` é salvo (se passar no filtro de CSS), e a pessoa pode desligá-lo; terminal proposto abre direto da lista.
- **O que NÃO muda, nos dois modos:** o agente **nunca instala, aprova nem abre terminal**: instalar e abrir são ações da pessoa. O filtro de CSS dos boosts, a validação dos comandos de terminal (programa, não linha de shell), o isolamento de plugins (sem rede) e o aviso do primeiro pedido ao agente continuam.
- **Risco assumido:** no modo automático, algo escrito pelo agente ou por outra pessoa passa a valer sem ser lido (um boost pode esconder partes de um site; um plugin editado ganha o conteúdo novo). A tela da engrenagem diz isso por extenso. Um plugin continua sem rede e sem acesso a arquivos.

### 8.1 Extras da fase 6 **[HOJE v0]**

- **Boosts (CSS por site).** O agente propõe em `boosts.json` (`{ nome, sites, css }`); só vale depois de você ler o CSS exato e ligar. A aprovação é **selada** (HMAC, chave fora da pasta do agente) em `boosts-aprovados.json` e vale para **aquele CSS e aqueles sites**: mudar qualquer parte volta a pedir revisão. **Só CSS**, sem JavaScript; recusados `@import`, `url()` que não seja imagem `data:`, `image-set`, `@font-face`, barra invertida e HTML (CSS lê atributos e envia dados por `url()`, sem JS). `*.dominio` casa subdomínios, não o próprio domínio. **Limite conhecido:** CSS aprovado ainda pode esconder ou disfarçar partes do próprio site (um aviso, um botão), por isso a tela de revisão mostra o CSS inteiro e o diz.
- **Arquivo de abas.** `ajustes.arquivar_apos_horas` (padrão **0 = desligado**): abas soltas paradas há esse tempo saem da barra e vão para `userData/arquivo.json`; "Abas arquivadas…" reabre. Nunca arquiva a ativa, fixa, terminal, divisão, carregando ou com som; grava antes de fechar; nada é apagado. As abas soltas não sobrevivem a reiniciar o app, então o arquivo só guarda o que saiu **durante** uma sessão.
- **Notas.** Um `.md` por nota em `userData/notas/` (**privado: fora da pasta que o agente de IA edita**), criado pela barra de comandos ("Notas…": digite e Enter). Texto sempre mostrado como texto; nomes só os gerados pelo navegador; apagar **move** para `notas/.removidas/`. Sem editor: para mudar uma nota, edite o arquivo.
- **Painéis de plugin.** Permissão `paineis` (médio) e `paineis: [{ id, titulo, arquivo.html }]` no manifesto: uma página **do próprio plugin** numa aba isolada, **sem rede** (só os arquivos da pasta do plugin e `data:`), **sem a ponte do navegador**, sem permissões; o nome do plugin vem sempre na frente do título; nunca dorme; fecha sozinha se o plugin for desligado, alterado ou removido. O HTML entra no hash do lock como qualquer arquivo. **Limite conhecido:** o texto de um painel pode imitar partes de um site, por isso a permissão é "médio" e a aba mostra o plugin na frente.
- **Ainda não existe:** Boosts com JavaScript (exigiriam `paginas.js:<host>`), painéis laterais fixos ao lado da página, editor de notas, e testes de tudo isto no Windows e Linux.

## 9. Desempenho e leveza

**[HOJE]** Medido no macOS (Electron 45):

| Métrica | Valor |
|---|---|
| Instalado | 252 MB (o motor é quase tudo; o código do app tem uns 6 MB) |
| Instalador `.dmg` | 113 MB |
| Memória, 6 abas | 978 MB, e **509 MB com 5 dormindo (48% a menos)** |

A memória é a soma do que o Electron informa por processo e conta memória compartilhada mais de uma vez: **serve para comparar, não como valor absoluto**.
A única alavanca grande de memória é **dormir abas paradas** (`dormir_apos_min`, padrão 30): a aba é destruída e fica só o endereço e o título; ao acordar recarrega a página
(o histórico de voltar/avançar dela se perde). Aba ativa, com som ou carregando nunca dorme; fixa nasce dormindo.

**Orçamento (regra de contribuição):** `npm run medir -- --limite-mb N` falha o CI se uma aba passar do limite. Plugins carregam sob demanda e têm orçamento próprio (§6.4).
O instalador só diminui trocando de motor (Tauri), o que perde a consistência entre sistemas: não é plano, é plano B.

## 10. Plataformas e distribuição

- **[HOJE]** Código sem nada específico de macOS (caminhos com `path`, atalhos `CommandOrControl`). Testado **apenas no macOS**. No Windows e Linux a barra de título é a nativa por padrão; `barra_de_titulo: "propria"` (opcional) põe os botões da janela sobre a interface, e **só o layout foi testado, simulado no Mac**.
- **[HOJE, mas ainda não executado no GitHub]** `.github/workflows/ci.yml` roda `npm test`, o autoteste (no Linux com tela virtual e `--no-sandbox`), a medição de peso (informativa) e `npm run check` sobre `defaults/`, em
  macOS, Windows e Linux. O YAML foi validado e o autoteste roda com `--no-sandbox` no macOS, mas **nunca rodou em Windows nem em Linux**: o primeiro CI vai mostrar o que quebra, e isso é esperado.
- **[HOJE, parcial]** `electron-builder` empacota para os três sistemas (testei localmente as três pastas de app e rodei o app **empacotado** do macOS: `--clonar-interface` e `--check` funcionam a partir do `asar`).
  O `.dmg` tem 113 MB. **Não testado:** gerar `.exe`, `AppImage` e `.deb` (só a pasta do app, no Mac), nem instalar e abrir em Windows e Linux. O `author`/`maintainer` do `package.json` é um **placeholder** a trocar antes de publicar.
- **[HOJE]** `.github/workflows/release.yml`: ao publicar uma tag `vX.Y.Z`, monta os instaladores nos três sistemas, gera `SHA256SUMS.txt` e cria a Release. **Sem assinatura de código.**
- **[PROPOSTA]** `brew install --cask`, `winget` e um script de instalação com verificação de checksum: dependem de existir uma Release publicada.
- **Assinatura de código** custa (conta de desenvolvedor da Apple; certificado no Windows). Sem ela, o macOS e o Windows mostram alerta de app não confiável. Decisão pendente: lançar sem assinar, avisando, ou financiar a assinatura.
- Atualização automática fica **desligada por padrão** (princípio 1); quando existir, será opt-in, vinda de GitHub Releases.

## 11. Riscos conhecidos

| Risco | Detalhe | Mitigação |
|---|---|---|
| **Electron não é um navegador de uso geral** | Login do Google costuma recusar navegadores embutidos; DRM (Netflix, Spotify) exige uma versão especial do Electron; extensões do Chrome só em parte | aceito para o nicho; avaliar fork de Chromium ou Firefox se for um impeditivo real |
| **Segurança do Chromium** | cada correção do Chromium exige novo lançamento nosso | acompanhar as versões do Electron; processo de lançamento enxuto |
| **Plugins maliciosos** | o maior risco do projeto | §6: isolamento, permissões, travamento por commit, sem atualização automática |
| **Pty nativo** | módulo nativo por sistema, difícil de manter | protótipo nos três sistemas antes de prometer |
| **Cópia do Arc** | só o jeito e o fluxo, nunca o nome, o logotipo nem os ícones | revisar a identidade visual antes de uma versão pública |
| **Dependência de um mantenedor** | projeto de uma pessoa só | governança e documentação desde cedo (§12) |

## 12. Comunidade e contribuição **[PROPOSTA]**

- **Licença: decisão pendente.** MIT/Apache (qualquer um pode fechar um derivado) ou GPL (derivados continuam abertos). Precisa estar definida **antes** da primeira contribuição externa.
- Pacote mínimo para contribuir: `CONTRIBUTING.md`, modelo de plugin (repositório-molde), `docs/decisoes/` com registros curtos de decisão (um arquivo por decisão), e o CI da seção 10.
- **Regra de revisão:** toda mudança que adicione um comando de IPC, uma permissão ou uma ação precisa de teste e de uma nota em `docs/decisoes/`.
- Plugins são de quem os cria, em repositórios próprios: o projeto só mantém o contrato (`api`), o repositório-molde e a lista curada opcional.

## 13. Roteiro

| Fase | Entrega | Pronto quando |
|---|---|---|
| **0. Protótipo** | **[HOJE]** abas, espaços, favoritos, barra de comandos, dormir abas, guia do agente, `--check`, emergência | autoteste e testes de lógica passando, só no macOS |
| **1. Uso diário** | **[HOJE]** histórico local, marcadores, downloads, busca na página, divisão de tela, tema claro, reordenar abas arrastando, janela de permissões, versão em `estado.json`, sessão por espaço | dá para trabalhar um dia inteiro nele (**ainda não verificado em uso real**; videochamada com câmera real não foi testada) |
| **2. Qualidade multiplataforma** | **[HOJE, falta rodar nos outros sistemas]** camadas do usuário e interface clonável (premissa), barra de título própria opcional, CI e release escritos, empacotamento validado no Mac. **Faltam:** rodar o CI e corrigir o que quebrar em Windows e Linux, testar a barra de título e os instaladores lá, `brew`/`winget`/script | o autoteste inteiro passa no Windows e no Linux **no CI** |
| **3. Plugins v0** | **[HOJE]** manifesto, instalação por pasta ou git com quarentena e lock, revisão, permissões, temas e comandos isolados, adulteração desliga, atualizar e remover, `--revisar-plugin`, interface sem rede. **Faltam:** testar em Windows e Linux, lista curada, painéis | plugin de terceiro instalado, revisado e removido sem tocar no navegador (**verificado no Mac, com plugins de exemplo; nenhum plugin de terceiro real foi usado**) |
| **4. Importação** | **[HOJE]** Chromium, Firefox e Arc (tolerante), com revisão, cópia segura, filtro de dado hostil, fusão sem perda e `--importar` somente leitura. **Faltam:** rodar num **perfil real** (nenhum foi lido por teste), Windows e Linux, e confirmar o formato real do Arc | importar um perfil real sem perda e sem tocar na origem (**provado em fixtures sintéticas; não em perfil real**) |
| **5. Terminal com IA** | **[HOJE v0]** pty (node-pty + xterm), perfis só aprovados e selados, aba de terminal, Claude Code real verificado no Mac. **Faltam:** Windows e Linux (o CI roda `--probar-pty`), permissão `terminal` para plugins | o terminal abre e roda um programa nos três sistemas (**provado só no macOS**) |
| **6. Extras** | **[HOJE v0]** Boosts só com CSS, arquivo de abas (opt-in), notas privadas e painéis de plugin (aba isolada, sem rede). **Faltam:** Boosts com JavaScript, painéis laterais, editor de notas, Windows e Linux | cada extra passa pelo mesmo modelo de revisão e aprovação (**verificado só no macOS, com páginas locais**) |

## 14. Decisões em aberto

| # | Decisão | Opções | Recomendação |
|---|---|---|---|
| 1 | Base técnica | Electron · fork de Chromium · fork de Firefox · Tauri | Electron agora; reavaliar na fase 2 |
| 2 | Licença | MIT/Apache · GPL | decidir antes de aceitar contribuição de fora |
| 3 | Nome | o atual é provisório | escolher antes de qualquer lançamento público |
| 4 | Instalação de plugin | git do sistema · download pelo navegador | **resolvida na v0:** git do sistema (ou pasta local), com as travas do §6.5; sem git, o erro diz isso. Reavaliar o download pelo navegador se faltar git para quem é leigo |
| 5 | Registro de plugins | nenhum · lista curada em git | lista curada, opcional e desligada por padrão |
| 6 | Assinatura de código | lançar sem assinar · financiar | sem assinar no início, avisando |
| 7 | Idioma do guia e dos documentos | PT-BR · EN · ambos | ambos, antes de uma versão internacional |

## 15. Como confirmar o que está dito aqui

- `npm test`: lógica pura, validadores, o guia e a coerência dos padrões com o validador.
- `npm run selftest`: usa a interface de verdade (clica, digita, fixa, cria espaço, baixa um arquivo de um servidor local, busca na página, divide a tela, arrasta abas, marca páginas, responde a pedidos de permissão, troca o tema, quebra a config de propósito, confere o guia, o `--check` e a emergência): 101 verificações, incluindo a simulação de uma atualização, a interface clonada, o ciclo completo de plugins e a importação (perfis sintéticos do Chrome e do Firefox, banco corrompido, dado hostil, origem intacta, importar duas vezes).
- `npm run medir`: disco, memória e o efeito de dormir abas.
- `npm run check`: valida a config do usuário sem abrir janela.
