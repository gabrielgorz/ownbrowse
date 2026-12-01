// A unica ponte entre a interface e o processo principal. A interface so enxerga estas funcoes, nunca o Node.
const { contextBridge, ipcRenderer } = require("electron");
const ouve = (canal, fn) => ipcRenderer.on(canal, (_e, dado) => fn(dado));
contextBridge.exposeInMainWorld("nav", {
  pronto: () => ipcRenderer.invoke("pronto"),
  area: r => ipcRenderer.send("area", { x: r.x, y: r.y, width: r.width, height: r.height }),
  novaAba: u => ipcRenderer.send("nova-aba", u), fecharAba: id => ipcRenderer.send("fechar-aba", id), ativarAba: id => ipcRenderer.send("ativar-aba", id),
  ir: u => ipcRenderer.send("ir", u), acao: n => ipcRenderer.send("acao", n),
  aoMudarAbas: fn => ouve("abas", fn), aoMudarConfig: fn => ouve("config", fn), aoFocarEndereco: fn => ouve("foco-endereco", fn),
});
