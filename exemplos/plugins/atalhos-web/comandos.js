// Roda isolado: sem rede, sem arquivos, sem Node. So existe `plugin.*`, e cada chamada e conferida contra as permissoes que a pessoa aprovou.
plugin.aoComando(async (id) => {
  if (id === "abrir-hn") {
    await plugin.abas.abrir("https://news.ycombinator.com");          // exige "abas.controlar"
  } else if (id === "titulo-aba") {
    const aba = await plugin.abas.ativa();                              // exige "abas.ler"
    await plugin.mensagem(aba ? `${aba.titulo} (${aba.url})` : "nenhuma aba");   // a mensagem aparece com o nome do plugin na frente
  }
});
