// Camadas: o que e do programa (muda a cada atualizacao) e o que e do usuario (NUNCA e tocado por uma atualizacao). Regras puras, testadas com `npm test`.
// Do usuario: ajustes.json, teclas.json, estilo.css, interface/ (clone da interface), minhas-instrucoes.md, plugins/ (futuro). Do programa: o app, defaults/ e o guia gerado.
const API_INTERFACE = 1;   // suba quando mudar o contrato de window.nav (preload.js) ou a estrutura que a interface de um usuario precisa seguir

// Ajustes que faltam no arquivo do usuario ganham o PADRAO em memoria, sem reescrever o arquivo: uma versao nova com um campo novo nao muda o comportamento calado.
const padroesAjustes = campos => Object.fromEntries(Object.entries(campos).map(([k, c]) => [k, c.padrao]));
const comPadroes = (campos, usuario) => ({ ...padroesAjustes(campos), ...usuario });

// Atalhos que o programa traz e o usuario nao tem (ele pode ter removido de proposito, entao so LISTAMOS, nunca recolocamos).
function atalhosFaltando(padrao, usuario) {
  const usadas = new Set(Object.values(usuario || {}));
  return Object.entries(padrao || {}).filter(([, acao]) => !usadas.has(acao)).map(([tecla, acao]) => ({ tecla, acao }));
}

// Qual interface carregar: a do usuario (clone) so se estiver inteira e feita para esta API. Senao a padrao, SEM apagar nem mexer no clone.
function escolheInterface({ temDir, temIndex, manifesto, apiAtual = API_INTERFACE }) {
  if (!temDir) return { usar: "padrao" };
  if (!temIndex) return { usar: "padrao", aviso: "interface/ existe mas não tem index.html: usando a interface padrão (a sua pasta não foi tocada)" };
  if (!manifesto || !Number.isInteger(manifesto.api)) return { usar: "padrao", aviso: "interface/interface.json ausente ou sem \"api\": usando a interface padrão (a sua pasta não foi tocada)" };
  if (manifesto.api !== apiAtual) return { usar: "padrao", aviso: `a sua interface é para a API ${manifesto.api} e esta versão usa a ${apiAtual}: usando a interface padrão. A sua pasta foi mantida; compare-a com referencia/interface/ e atualize-a` };
  return { usar: "usuario" };
}

// A interface (clonada ou nao) NAO tem rede nenhuma: so arquivos locais e data:. Os icones dos sites chegam prontos do processo principal (favicon.js).
// Isso fecha o canal de vazamento (um CSS de plugin poderia pedir uma imagem para contar quais sites voce abre).
function requisicaoDaInterface(url) {
  return /^(file|data|devtools|blob):/.test(url);
}
module.exports = { API_INTERFACE, padroesAjustes, comPadroes, atalhosFaltando, escolheInterface, requisicaoDaInterface };
