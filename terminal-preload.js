// Preload da pagina do terminal: a UNICA ponte entre o xterm (uma pagina local, sem rede) e o pty que o processo principal mantem.
// A pagina so enxerga o PROPRIO terminal: o main identifica quem chama pelo webContents e ignora qualquer outro.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("term", {
  pronto: () => ipcRenderer.invoke("terminal-pronto"),                       // { titulo, buffer, saiu }
  entrada: dados => ipcRenderer.send("terminal-entrada", String(dados)),     // o que a pessoa digitou
  tamanho: (colunas, linhas) => ipcRenderer.send("terminal-tamanho", Number(colunas), Number(linhas)),
  aoDados: fn => ipcRenderer.on("terminal-dados", (_e, d) => fn(String(d))),
  aoSair: fn => ipcRenderer.on("terminal-saiu", (_e, codigo) => fn(codigo)),
});
