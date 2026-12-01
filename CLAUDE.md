# Instruções para o agente

Este é um navegador em Electron cuja **interface é feita de arquivos**. Quando o usuário pedir "deixa mais escuro", "abas na lateral",
"atalho para X", você muda os arquivos de `config/`. A janela se atualiza sozinha em menos de 1 segundo.

## O que você edita (e o que muda)

| Arquivo | Para quê |
|---|---|
| `config/estilo.css` | Visual. Sobrescreva as variáveis: `--fundo --superficie --texto --texto-suave --borda --cor-destaque --raio --fonte --largura-abas --altura-barra`. Pode escrever CSS livre para: `#lateral`, `#pill` (endereço atual), `.fav` (favoritos = abas fixas), `.aba`, `.aba.ativa`, `.espaco-ponto`, `#conteudo` (a página, cartão arredondado), `#paleta-caixa` (barra de comandos). `--cor-espaco` é trocada pelo JS conforme o espaço ativo; mude `--cor-destaque` para não acompanhar |
| `config/ajustes.json` | `abas`: `"arc"` (barra lateral, padrão) ou `"topo"` (clássico, endereço e abas no alto); `busca`: URL http(s) com `%s`; `inicio`: URL http(s) da aba nova; `dormir_apos_min`: minutos parada até a aba dormir (descarta a página e libera memória; `0` desliga; padrão 30) |
| `config/teclas.json` | `{ "Tecla": "acao" }`. Ações: `nova-aba paleta-nova-aba paleta-endereco fixar-aba espaco-proximo fechar-aba foco-endereco recarregar voltar avancar aba-proxima aba-anterior inspecionar-interface`. Use `CommandOrControl` (vira Cmd no Mac e Ctrl no Windows) |

Se você errar um arquivo, **a janela continua com a última versão boa** e mostra o erro numa faixa vermelha (também em `config/erro.txt`).
Depois de editar, confira: `config/erro.txt` não pode existir. Para ver o resultado: `npm run selftest` (abre, testa, tira print em `selftest.png`).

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
