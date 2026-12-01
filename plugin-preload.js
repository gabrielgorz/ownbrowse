// Preload do contexto ISOLADO de um plugin (uma pagina oculta, em sandbox, sem Node, sem rede). E a unica ponte do plugin: `window.plugin`.
// Cada chamada vai ao processo principal, que confere se o plugin tem a permissao aprovada. O plugin nunca e a barreira.
const { contextBridge, ipcRenderer } = require("electron");
let manipulador = null;
ipcRenderer.on("plugin-executar", (_e, id) => {
  Promise.resolve().then(() => manipulador && manipulador(String(id))).catch(e => ipcRenderer.send("plugin-erro", String((e && e.message) || e).slice(0, 200)));
});
const chama = (nome, arg) => ipcRenderer.invoke("plugin-api", nome, arg);
contextBridge.exposeInMainWorld("plugin", {
  aoComando: fn => { if (typeof fn === "function") manipulador = fn; },     // fn(idDoComando)
  mensagem: texto => chama("mensagem", String(texto)),                       // mostra um aviso, sempre com o nome do plugin na frente
  abas: {
    ativa: () => chama("abas.ativa"),                                        // { titulo, url }   (abas.ler)
    abrir: url => chama("abas.abrir", String(url)),                          // abre em aba nova  (abas.controlar)
    navegar: url => chama("abas.navegar", String(url)),                      // leva a aba atual  (abas.controlar)
  },
});
