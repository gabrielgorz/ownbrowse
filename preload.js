// A unica ponte entre a interface e o processo principal. A interface so enxerga estas funcoes, nunca o Node.
const { contextBridge, ipcRenderer } = require("electron");
const ouve = (canal, fn) => ipcRenderer.on(canal, (_e, dado) => fn(dado));
contextBridge.exposeInMainWorld("nav", {
  pronto: () => ipcRenderer.invoke("pronto"),
  area: r => ipcRenderer.send("area", { x: r.x, y: r.y, width: r.width, height: r.height }),
  novaAba: u => ipcRenderer.send("nova-aba", u), fecharAba: id => ipcRenderer.send("fechar-aba", id), ativarAba: id => ipcRenderer.send("ativar-aba", id),
  fixar: id => ipcRenderer.send("fixar", id), ativarEspaco: id => ipcRenderer.send("espaco-ativar", id), criarEspaco: nome => ipcRenderer.send("espaco-criar", nome),
  historico: q => ipcRenderer.invoke("historico", q), limparHistorico: () => ipcRenderer.send("historico-limpar"),
  mostrarDownload: id => ipcRenderer.send("download-mostrar", id), cancelarDownload: id => ipcRenderer.send("download-cancelar", id),
  buscarNaPagina: (texto, direcao) => ipcRenderer.send("busca-pagina", texto, direcao), buscarNaPaginaFim: () => ipcRenderer.send("busca-pagina-fim"),
  dividir: id => ipcRenderer.send("dividir", id), sairDivisao: () => ipcRenderer.send("sair-divisao"),
  responderPermissao: (id, permitir, lembrar) => ipcRenderer.send("permissao-responder", id, permitir, lembrar), permissoesSite: () => ipcRenderer.invoke("permissoes-site"), revogarPermissoes: () => ipcRenderer.send("permissao-revogar"),
  moverAba: (id, alvoId, fixar) => ipcRenderer.send("mover-aba", id, alvoId, fixar),
  marcadores: q => ipcRenderer.invoke("marcadores", q), marcarPagina: () => ipcRenderer.send("marcador-alternar"),
  instalarPlugin: origem => ipcRenderer.invoke("plugin-instalar", origem), decidirPlugin: (id, aceitar) => ipcRenderer.invoke("plugin-decidir", id, aceitar), listarPlugins: () => ipcRenderer.invoke("plugin-listar"),
  acaoPlugin: (id, nome) => ipcRenderer.invoke("plugin-acao", id, nome), paineisPlugins: () => ipcRenderer.invoke("plugin-paineis"), abrirPainelPlugin: (plugin, painel) => ipcRenderer.invoke("plugin-abrir-painel", plugin, painel), comandosPlugins: () => ipcRenderer.invoke("plugin-comandos"), executarComando: (plugin, comando) => ipcRenderer.invoke("plugin-executar-comando", plugin, comando),
  importarFontes: () => ipcRenderer.invoke("importar-fontes"), importarLer: alvo => ipcRenderer.invoke("importar-ler", alvo), importarAplicar: (id, escolha) => ipcRenderer.invoke("importar-aplicar", id, escolha), importarDescartar: id => ipcRenderer.send("importar-descartar", id),
  agenteEstado: () => ipcRenderer.invoke("agente-estado"), agentePreparar: () => ipcRenderer.invoke("agente-preparar"), agenteAprovar: id => ipcRenderer.invoke("agente-aprovar", id),
  agentePedir: texto => ipcRenderer.invoke("agente-pedir", texto), agenteCancelar: () => ipcRenderer.invoke("agente-cancelar"), agenteDesfazer: id => ipcRenderer.invoke("agente-desfazer", id),
  segurancaLer: () => ipcRenderer.invoke("seguranca-ler"), segurancaGravar: v => ipcRenderer.invoke("seguranca-gravar", v), boostsLigar: (nome, ligado) => ipcRenderer.invoke("boosts-ligar", nome, ligado), terminalAbrirDireto: chave => ipcRenderer.invoke("terminal-abrir-direto", chave),
  boostsLista: () => ipcRenderer.invoke("boosts-lista"), boostsPreparar: nome => ipcRenderer.invoke("boosts-preparar", nome), boostsAprovar: id => ipcRenderer.invoke("boosts-aprovar", id), boostsRevogar: id => ipcRenderer.invoke("boosts-revogar", id),
  notasLista: () => ipcRenderer.invoke("notas-lista"), notasCriar: (texto, pagina) => ipcRenderer.invoke("notas-criar", texto, pagina), notasRemover: nome => ipcRenderer.invoke("notas-remover", nome),
  arquivoLista: () => ipcRenderer.invoke("arquivo-lista"), arquivoReabrir: (url, em) => ipcRenderer.invoke("arquivo-reabrir", url, em), arquivoLimpar: () => ipcRenderer.invoke("arquivo-limpar"),
  terminalLista: () => ipcRenderer.invoke("terminal-lista"), terminalPreparar: chave => ipcRenderer.invoke("terminal-preparar", chave), terminalAprovar: id => ipcRenderer.invoke("terminal-aprovar", id),
  terminalAbrir: perfilId => ipcRenderer.invoke("terminal-abrir", perfilId), terminalRevogar: perfilId => ipcRenderer.invoke("terminal-revogar", perfilId),
  abrir: (entrada, modo) => ipcRenderer.send("abrir", entrada, modo), paleta: aberta => ipcRenderer.send("paleta", aberta), acao: n => ipcRenderer.send("acao", n),
  aoMudarAbas: fn => ouve("abas", fn), aoMudarConfig: fn => ouve("config", fn), aoAbrirPaleta: fn => ouve("paleta", fn), aoAbrirConfiguracoes: fn => ouve("configuracoes-abrir", fn), aoMudarDownloads: fn => ouve("downloads", fn), aoAbrirBusca: fn => ouve("busca-abrir", fn), aoPedirPermissao: fn => ouve("permissao-pedido", fn), aoMensagemPlugin: fn => ouve("plugin-mensagem", fn), aoResultadoBusca: fn => ouve("busca-resultado", fn),
});
