// A tela do terminal (xterm.js). Tudo o que o programa escreve e DADO NAO CONFIAVEL: o xterm so desenha. Nao carregamos o addon de links nem o de
// area de transferencia, entao um programa nao consegue abrir enderecos nem escrever na sua area de transferencia por sequencias de escape (OSC 8, OSC 52),
// e o titulo que o programa pede nao e usado em lugar nenhum (nao ha como se passar por outra coisa na barra lateral).
const tela = new Terminal({   // (nao pode se chamar "term": a ponte do preload ja cria o global window.term)
  fontFamily: 'ui-monospace, Menlo, "SF Mono", Consolas, "Liberation Mono", monospace', fontSize: 13, cursorBlink: true, scrollback: 5000, macOptionIsMeta: true, allowProposedApi: false,
  theme: { background: "#14141a", foreground: "#e6e6ee", cursor: "#e6e6ee", selectionBackground: "#3b3b52" },
});
const fit = new FitAddon.FitAddon();
tela.loadAddon(fit);
tela.open(document.getElementById("t"));
const ajusta = () => { try { fit.fit(); } catch { /* ainda sem tamanho */ } };
tela.onData(d => window.term.entrada(d));
tela.onResize(({ cols, rows }) => window.term.tamanho(cols, rows));
window.term.aoDados(d => tela.write(d));
window.term.aoSair(c => tela.write(`\r\n\x1b[2m[o processo terminou${c === null || c === undefined ? "" : " com código " + c}. Feche a aba.]\x1b[0m\r\n`));
new ResizeObserver(ajusta).observe(document.body);
window.term.pronto().then(r => { document.title = r.titulo; if (r.buffer) tela.write(r.buffer); if (r.saiu !== null && r.saiu !== undefined) tela.write(`\r\n\x1b[2m[o processo já terminou com código ${r.saiu}]\x1b[0m\r\n`); ajusta(); window.term.tamanho(tela.cols, tela.rows); tela.focus(); });
// So para o autoteste conferir o que esta na tela (texto da tela, sem estilo). Nao da acesso a nada que a propria pagina nao ja tenha.
window.__texto = () => { const b = tela.buffer.active; let s = ""; for (let i = 0; i < b.length; i++) s += (b.getLine(i)?.translateToString(true) ?? "") + "\n"; return s; };
