# Navegador (protótipo)

Navegador em **Electron** (Chromium) para macOS e Windows, com a interface feita de arquivos que o agente edita: estilo, layout e teclas.

```
npm install
npm start          # abre o navegador
npm test           # lógica de URL e validação de config
npm run selftest   # abre, navega, troca estilo/layout, quebra a config de propósito, tira print e confere
```

## O que tem
Abas (`Ctrl/Cmd+T`, `W`, `Ctrl+Tab`), barra de endereço com busca, voltar/avançar/recarregar, abas no topo ou na lateral, tema por CSS,
teclas configuráveis, recarga automática da interface, faixa de erro quando um arquivo de config está inválido.

## O que NÃO tem (é protótipo)
Favoritos, histórico, downloads, extensões, senhas, perfis, atualização automática, janela anônima. A sessão não persiste entre aberturas.

## Windows
Sem código específico de Mac. **Ainda não rodou em Windows**: foi desenvolvido e testado no macOS. Para empacotar `.exe`, adicione o
`electron-builder` (`npx electron-builder --win`); não incluí para o protótipo não depender dele.

## Estrutura
`main.js` (janela, abas, menu, vigia de `config/`) · `preload.js` (ponte) · `url.js` (regras puras e validação) · `shell/` (interface) · `config/` (o que o agente edita)
