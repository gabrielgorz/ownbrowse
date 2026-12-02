# Navegador (protótipo)

Navegador em **Electron** (Chromium) para macOS e Windows, com a interface feita de arquivos que o agente edita: estilo, layout e teclas.

```
npm install
npm start          # abre o navegador
npm test           # lógica de URL e validação de config
npm run medir      # mede disco e memória (1 aba, 6 abas, 6 com 5 dormindo) e confere que aba dormindo acorda; `-- --limite-mb 600` barra regressão no CI
npm run empacotar  # app sem instalador, em dist/ (só os idiomas pt-BR e en-US)
npm run instalador # gera o instalador do sistema em que você está (dmg no Mac; exe no Windows; AppImage/deb no Linux)
npm run clonar-interface # copia a interface para ~/.config/navegador/interface (sua, nunca atualizada)
npm run revisar-plugin -- <pasta ou https do git> # mostra a revisao de um plugin, sem instalar
npm run importar -- [chrome|firefox|edge|brave|arquivo] # mostra o que importaria, sem importar nada
npm run selftest   # abre, navega, troca estilo/layout, quebra a config de propósito, tira print e confere
```

## O que tem
Interface inspirada no Arc (sem o nome, o logotipo nem os ícones dele): barra lateral com o endereço atual, **favoritos** (abas fixas, em grade),
abas com ícone do site, **espaços** coloridos (cada um com as suas abas; o fundo toma a cor do espaço), página como cartão arredondado e **barra de comandos**
(`Cmd/Ctrl+T` nova aba, `Cmd/Ctrl+L` ir para: busca abas, abre endereços, cria espaço com "espaço Nome", e roda comandos). `Cmd/Ctrl+D` fixa a aba.
Espaços e abas fixas persistem entre aberturas (`estado.json` na pasta de dados do app). Também: busca, voltar/avançar/recarregar, layout clássico `"topo"`,
tema por CSS, teclas configuráveis, recarga automática da interface, faixa de erro quando um arquivo de config está inválido.

Uso diário: **histórico** local (aparece na barra de comandos; "Limpar o histórico" apaga), **downloads** com painel e nome de arquivo sanitizado, **busca na página** (`Cmd/Ctrl+F`),
**divisão de tela** (`Cmd/Ctrl+Shift+D`), **tema** escuro, claro ou do sistema (`"tema"` em `ajustes.json`, vale também para os sites), **sessão separada por espaço** (cada espaço tem os seus logins)
e permissões de sites pedidas a você (o que não for pedido é negado). **Marcadores** (estrela ao lado do endereço, `Cmd/Ctrl+Alt+D`; aparecem na barra de comandos), **reordenar abas arrastando** (soltar entre os favoritos fixa; soltar na lista desafixa) e **janela de permissões** na lateral (câmera, microfone, localização, notificações: permitir, negar ou lembrar por site; "Revogar" na barra de comandos).
Ainda não: pastas de marcadores, impressão, janela anônima, e importar de outros navegadores.

No macOS a janela não tem barra de título (os três botões ficam sobre a barra lateral). No Windows/Linux fica a barra nativa: a personalizada ainda não foi testada lá.

## Leveza (medido no macOS, Electron 45)
Instalado 250 MB (quase tudo é o Chromium); instalador .dmg 113 MB. Memória com 6 abas: 942 MB; com 5 dormindo: 460 MB (-51%). Tirar idiomas economizou só 3 MB no Mac (o peso é o motor). O código do app em si é ~6 MB. Dormir aba é a única alavanca grande de memória.

## O que NÃO tem (é protótipo)
Favoritos, histórico, downloads, extensões, senhas, perfis, atualização automática, janela anônima. A sessão não persiste entre aberturas.

## Windows
Sem código específico de Mac. **Ainda não rodou em Windows**: foi desenvolvido e testado no macOS. Para empacotar `.exe`, adicione o
`electron-builder` (`npx electron-builder --win`); não incluí para o protótipo não depender dele.

## Configuração e agente
A configuração do usuário mora em `~/.config/navegador` (`ajustes.json`, `teclas.json`, `estilo.css`), semeada de `defaults/`. A cada início o navegador escreve
ali o **guia do agente** (`AGENTS.md`, `CLAUDE.md`, `schema/`, `referencia/`), gerado do que o código aceita, então nunca fica desatualizado. `npm run check` confere a
config sem abrir janela; `Control+Alt+Shift+Escape` repõe o padrão.

## Tudo é seu, e atualização nenhuma desfaz
O navegador é feito para a pessoa (ou a IA dela) mudar o que quiser: `estilo.css`, `ajustes.json` e `teclas.json` em `~/.config/navegador`, e, para mudar a **estrutura**,
`navegador --clonar-interface` (`npm run clonar-interface`), que copia a interface para `interface/`. O que você cria ou clona **nunca é apagado, sobrescrito nem atualizado**: campos novos de
ajuste valem com o padrão sem mexer no seu arquivo, atalhos novos só são listados, e se uma versão mudar a API da interface o navegador usa a padrão, avisa e **mantém o seu clone intacto**.
Preferências para a IA vão em `minhas-instrucoes.md`. Detalhes em [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md), seção 5.1.

## Pedir uma mudança pelo "+"
No navegador, abra o **"+"** (ou `Cmd/Ctrl+T`) e **digite o que você quer diferente**: aparece **"Pedir ao agente"** (ou `Cmd/Ctrl+Enter` para pedir direto). O seu agente de IA (hoje o **Claude Code**) faz a mudança nos arquivos da sua personalização.
Na primeira vez você **aprova o comando exato**. Antes de cada pedido o navegador **tira uma foto**, depois mostra **o que mudou arquivo por arquivo** e deixa você **Desfazer** (nada é apagado). O agente só pode ler e editar arquivos, **não roda comandos**, e plugins que ele criar **só entram depois da sua revisão**.
**Já rodou de verdade com o Claude Code numa sessão no macOS** (pedidos de estilo, cancelar, **Desfazer** e criar um plugin que você revisa e instala); o autoteste usa um agente de teste. Ainda não foi exercitado com o Claude Code real: usar o comando do plugin instalado e um pedido que o agente recuse por falta de capacidade. Limites em [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md), seção 5.2.

## Plugins (v0: temas e comandos)
Um plugin é uma pasta (ou um repositório git `https`) com um `plugin.json`. Instale pela barra de comandos: **"Instalar plugin…"**, cole o endereço ou o caminho, e leia a revisão (permissões com nível, commit exato, arquivos).
**Nada é instalado sem o seu "Instalar"** (o agente nunca instala). Com a trava de aprovação ligada na engrenagem, atualizar mostra o que mudou e pede aprovação de novo, e **editar um plugin depois de aprovado o desliga** até você revisar; no modo padrão (automático) isso vale direto. Remover move para `plugins/.removidos/`.
O código de um comando roda isolado: **sem rede, sem arquivos, sem Node**. `navegador --revisar-plugin <origem>` mostra a revisão sem instalar. Modelos em `exemplos/plugins/`. Limites e riscos em [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md), seção 6: em especial, **um tema (`interface.estilo`) pode disfarçar avisos da interface**, por isso a permissão é "alta".

## Importar de outro navegador
Barra de comandos → **"Importar de outro navegador…"**: Chrome, Edge, Brave, Firefox e (tolerante) Arc. O navegador lê **uma cópia** (o original nunca é aberto nem alterado), mostra quantos favoritos e quantas páginas do histórico achou, e **só importa o que você marcar**.
O que você já tem **nunca é apagado nem reordenado**, e importar duas vezes não duplica. Senhas não são importadas. `navegador --importar [chrome|firefox|edge|brave|<arquivo do Arc>]` só mostra o que acharia. **Ainda não foi testado num perfil real** (só em perfis sintéticos): se rodar, conte o que aconteceu. Detalhes e limites em [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md), seção 7.

## Terminal
Barra de comandos → **"Novo terminal…"**: um terminal de verdade numa aba (shell do sistema, Claude Code se instalado, e os que o agente propuser em `terminais.json`). **Nada abre sem você aprovar o comando exato**; sites e plugins não abrem terminais. Testado só no macOS por enquanto (Windows e Linux dependem do CI). Detalhes em [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md), seção 8.

## Aprovação e a engrenagem
Por padrão o navegador **não pede aprovação** para plugins que você instala, boosts e terminais que o agente propõe: eles valem direto. Na engrenagem (Configurações) você liga **"Pedir minha aprovação"** e passa a revisar cada um antes. Essa escolha fica selada fora da pasta que o agente edita, então ele não consegue mudá-la. Em qualquer modo, **o agente nunca instala plugins nem abre terminais**: isso é sempre uma ação sua.

## Extras
- **Boosts:** estilos (CSS) por site que o agente propõe em `boosts.json`; valem assim que são salvos (com a trava ligada, só depois de você ler e ligar) e você os desliga em "Boosts: estilos por site…". Só CSS, nenhum código roda no site.
- **Abas arquivadas:** com `arquivar_apos_horas` (desligado por padrão), abas soltas paradas saem da barra e ficam recuperáveis ("Abas arquivadas…").
- **Notas:** "Notas…" na barra de comandos: digite e Enter. Ficam em arquivos `.md` privados no seu computador.
- **Painéis de plugin:** uma página do plugin numa aba isolada, sem rede (exemplo em `exemplos/plugins/painel-relogio/`).

## Arquitetura e contribuição
Leia [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md): como funciona hoje, o modelo de segurança, a proposta de plugins por git, o roteiro e as decisões em aberto.

## Estrutura
`main.js` (janela, abas, menu, vigia da config) · `preload.js` (ponte) · `url.js` (regras puras, validação, fonte única de ações e campos) · `guia.js` (gera o guia do agente) · `shell/` (interface) · `defaults/` (config padrão)
