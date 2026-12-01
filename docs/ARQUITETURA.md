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
           │ IPC (25 canais, ver §4)       │ cria/destrói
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
| `historico.js`, `downloads.js`, `permissoes.js`, `marcadores.js` | regras puras testadas: busca e limite do histórico, nome seguro de arquivo baixado, permissões de sites e marcadores |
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
| `interface/`, `minhas-instrucoes.md` | mesma pasta de config | **a pessoa** | camada dela (§5.1): nunca tocados por atualização |
| `estado.json` (espaços e abas fixas) | pasta de dados do app | o navegador | lido com limpeza defensiva (`limpaEstado`): cor, esquema e tamanho validados |
| `historico.jsonl` | pasta de dados do app | o navegador | só neste computador; `ajustes.historico: false` para de registrar; "Limpar o histórico" na barra de comandos apaga |
| cookies, cache | pasta de dados do app (Chromium) | Chromium | **uma sessão por espaço** (`persist:espaco-<id>`), como perfis separados; `sessao_por_espaco: false` junta todas. **[A CONFIRMAR]** que a sessão persiste entre aberturas do app (o teste cobre o isolamento entre espaços, não a persistência) |
| `permissoes.json` | pasta de dados do app | o navegador | decisões "lembrar" por site; lido com limpeza (`limpaPermissoes`) |
| `marcadores.json` | pasta de dados do app | o navegador | marcadores globais (não por espaço); gravado por arquivo temporário + renomear, para nunca ficar pela metade |
| downloads | pasta Downloads do sistema | o navegador | o nome do arquivo vem do site e é sanitizado (nunca sai da pasta); sem janela de pergunta |

`estado.json` tem campo `versao` (hoje 1). Arquivo de uma versão **mais nova** que o app é guardado de lado (`estado.json.versao-futura-<hora>`) em vez de lido ou sobrescrito.

Lacunas conhecidas: não há impressão, janela anônima, nem pastas de marcadores; não há importação de marcadores (fase 4).

## 4. Fronteiras de confiança

**[HOJE]** Quatro níveis, do mais confiável ao menos:

| Nível | Quem | Pode | Não pode |
|---|---|---|---|
| 1. Processo principal | o código do navegador | tudo | — |
| 2. Interface (`shell/`) | código do navegador | chamar os 25 canais de `window.nav` | Node, arquivos, rede além de favicons, navegar para fora |
| 3. Config do usuário | o usuário e o agente dele | mudar valores validados | executar código |
| 4. Sites | qualquer um | rodar JS na página | Node, a interface, esquemas `file:`/`javascript:`/`data:` |

Medidas já em vigor e testadas: `sandbox`, `contextIsolation`, `nodeIntegration: false` em todo conteúdo; CSP na interface (`default-src 'none'`); a interface nunca navega
nem abre janela; `will-navigate` e `window.open` filtrados por `permitida()` (só `http:`/`https:`); a interface troca DOM, nunca `innerHTML`.

Os 25 canais de IPC (`pronto`, `area`, `nova-aba`, `fechar-aba`, `ativar-aba`, `mover-aba`, `fixar`, `espaco-ativar`, `espaco-criar`, `historico`, `historico-limpar`,
`download-mostrar`, `download-cancelar`, `busca-pagina`, `busca-pagina-fim`, `permissao-responder`, `permissoes-site`, `permissao-revogar`, `marcadores`, `marcador-alternar`,
`paleta`, `dividir`, `sair-divisao`, `abrir`, `acao`) recebem dado não confiável e **validam no principal**: `abrir` passa por `resolve()`, `acao` aceita uma lista fixa,
`download-mostrar` só age sobre um download que o próprio app criou, a busca limita o tamanho do texto, e `marcador-alternar`, `permissao-revogar` e `permissoes-site` agem sempre
sobre a **aba ativa** (a interface não escolhe qual site). **Regra para novos comandos:** uma linha em `preload.js`, um handler em `main.js` que valida a entrada, e um teste.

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

## 6. Plugins **[PROPOSTA]**

Esta é a decisão mais arriscada do projeto: plugin de terceiros num navegador vê senhas, sessões e tudo o que o usuário abre. O desenho abaixo parte de
**código não confiável, isolado por padrão, com permissões declaradas, aprovadas e travadas em um commit exato**.

### 6.1 O que é um plugin

Um repositório git com um `plugin.json` na raiz:

```json
{
  "id": "tema-grafite",
  "nome": "Tema Grafite",
  "versao": "1.0.0",
  "api": 0,
  "descricao": "Um tema escuro e discreto",
  "autor": "fulana",
  "licenca": "MIT",
  "permissoes": ["interface.estilo"],
  "estilo": "estilo.css"
}
```

`api` é a versão do contrato; o navegador recusa plugin de `api` que não conhece. O `id` é minúsculo, `[a-z0-9-]`, e é o nome da pasta.

### 6.2 Tipos, do mais seguro ao mais poderoso

| Tipo | O que faz | Código | Risco |
|---|---|---|---|
| **Tema / estilo** | CSS para a interface | nenhum (só CSS) | baixo |
| **Comando** | itens na barra de comandos | JS isolado | médio |
| **Painel** | uma área na barra lateral | JS isolado + UI | médio |
| **Boost** (por site) | CSS/JS injetado em sites escolhidos | JS **dentro das páginas** | alto |
| **Terminal** | abre terminais (§8) | JS + processo do sistema | **crítico** |

A primeira versão da API (`api: 0`) cobre **só temas e comandos**. O resto entra depois, quando o modelo de permissões estiver provado.

### 6.3 Permissões

Declaradas no manifesto, mostradas na instalação, **verificadas pelo processo principal a cada chamada** (o plugin nunca é a barreira, o principal é).

| Permissão | Dá acesso a | Nível |
|---|---|---|
| `interface.estilo` | CSS na interface | baixo |
| `abas.ler` | título e endereço das abas | médio |
| `abas.controlar` | abrir, fechar e navegar abas | médio |
| `comandos` | registrar itens na barra de comandos | baixo |
| `rede:<host>` | chamar um host específico, e só ele | médio |
| `paginas.css:<host>` / `paginas.js:<host>` | alterar páginas daquele host | alto |
| `terminal` | abrir terminais | **crítico** |

Sem permissão, a chamada é recusada e registrada. Permissões **críticas** e **altas** aparecem em destaque na instalação, com o texto do que significam.

### 6.4 Execução isolada

Cada plugin com código roda em **um contexto próprio**: uma página oculta, em sandbox, sem Node e sem acesso a arquivos, criada **sob demanda** (só quando um comando dele é usado) e
destruída ao ficar ocioso. Só enxerga uma pequena API (`plugin.*`) cujos métodos o processo principal checa contra o manifesto aprovado. Plugin que passe do orçamento de CPU ou memória é encerrado e a pessoa é avisada.

### 6.5 Instalação, travamento e atualização

```
navegador plugin add https://github.com/fulana/tema-grafite        # ou, na interface, colando o link
```

1. Baixa o repositório numa pasta de quarentena e mostra: nome, autor, **permissões** e **o commit exato** (hash).
2. Só depois do "sim" da pessoa copia para `~/.config/navegador/plugins/<id>` e grava em `plugins.lock.json` o hash e as permissões aprovadas.
3. **Nunca atualiza sozinho.** Atualizar mostra o que mudou (manifesto e lista de arquivos alterados) e **pede aprovação de novo**, principalmente se as permissões cresceram.
4. Remover apaga a pasta e a entrada do lock.

Instalar de um link por git (HTTPS) é o caminho padrão; precisa do `git` instalado, ou do download do código pelo próprio navegador para quem não tiver. **[A CONFIRMAR]** qual dos dois adotar.

### 6.6 Descoberta, sem servidor

Não há loja nem registro central do projeto (princípio 1). Proposta: um repositório git público com uma **lista curada** de plugins (nome, link, hash revisado),
que o navegador só consulta se a pessoa ligar essa opção. Plugins também ficam descobríveis por um tópico no GitHub.

### 6.7 O limite honesto

Isolar JavaScript não é perfeito, e permissão declarada só protege se a pessoa a ler. Por isso: poucas permissões na primeira versão, travamento por commit,
nada de atualização automática e aviso forte nas permissões altas. **Um plugin com `paginas.js` ou `terminal` é tão poderoso quanto instalar um programa**, e é assim que o texto da
instalação deve dizer.

## 7. Importar de outros navegadores **[PROPOSTA]**

| De | O que importa | Como |
|---|---|---|
| Chrome, Edge, Brave (Chromium) | favoritos, histórico | lê **uma cópia** dos arquivos do perfil (nunca o original, que pode estar em uso) |
| Firefox | favoritos, histórico | lê uma cópia do banco do perfil |
| Arc | abas fixas e favoritos | pelo arquivo que o próprio Arc exporta (**o Arc deixa de funcionar em 22/12/2026**, e a exportação tem prazo; confirmar na fonte oficial) |
| Senhas | **só por CSV**, opcional | dependem do cofre do sistema; não lemos o cofre de outro programa |

Importar nunca apaga nada de origem e mostra um resumo antes de gravar.

## 8. Terminal com IA **[PROPOSTA]**

Um painel de terminal (pty real) dentro do navegador, em que a pessoa roda **qualquer** programa, inclusive uma CLI de IA.

- **Perfis de terminal** em `terminais.json`: `{ "nome": "claude", "comando": "claude", "args": [], "cwd": "~" }`. O navegador não conhece IA nenhuma: só roda o comando que o usuário configurou.
- **Só a interface abre terminal**, por ação da pessoa. Nenhuma página web e nenhum plugin sem a permissão `terminal` consegue. É o recurso mais perigoso do navegador.
- **Risco técnico a testar primeiro:** o pty exige um módulo nativo (`node-pty`) que precisa de binário por sistema. Windows usa o ConPTY. Fazer um protótipo mínimo nos três sistemas **antes** de prometer a funcionalidade.
- O guia do agente passa a documentar `terminais.json`.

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
| **3. Plugins v0** | manifesto, instalação por git com quarentena e lock, permissões, temas e comandos | plugin de terceiro instalado, revisado e removido sem tocar no navegador |
| **4. Importação** | Chromium, Firefox, Arc | importar um perfil real sem perda e sem tocar na origem |
| **5. Terminal com IA** | pty, perfis, permissão `terminal` | protótipo nos três sistemas antes de começar |
| **6. Extras** | Boosts (por site), painéis, notas, arquivamento automático | só depois do modelo de permissões provado |

## 14. Decisões em aberto

| # | Decisão | Opções | Recomendação |
|---|---|---|---|
| 1 | Base técnica | Electron · fork de Chromium · fork de Firefox · Tauri | Electron agora; reavaliar na fase 2 |
| 2 | Licença | MIT/Apache · GPL | decidir antes de aceitar contribuição de fora |
| 3 | Nome | o atual é provisório | escolher antes de qualquer lançamento público |
| 4 | Instalação de plugin | git do sistema · download pelo navegador | download pelo navegador (menos pré-requisito) |
| 5 | Registro de plugins | nenhum · lista curada em git | lista curada, opcional e desligada por padrão |
| 6 | Assinatura de código | lançar sem assinar · financiar | sem assinar no início, avisando |
| 7 | Idioma do guia e dos documentos | PT-BR · EN · ambos | ambos, antes de uma versão internacional |

## 15. Como confirmar o que está dito aqui

- `npm test`: lógica pura, validadores, o guia e a coerência dos padrões com o validador.
- `npm run selftest`: usa a interface de verdade (clica, digita, fixa, cria espaço, baixa um arquivo de um servidor local, busca na página, divide a tela, arrasta abas, marca páginas, responde a pedidos de permissão, troca o tema, quebra a config de propósito, confere o guia, o `--check` e a emergência): 59 verificações, incluindo a simulação de uma atualização e a interface clonada.
- `npm run medir`: disco, memória e o efeito de dormir abas.
- `npm run check`: valida a config do usuário sem abrir janela.
