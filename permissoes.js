// Permissoes de sites (camera, localizacao...): regras puras, testadas com `npm test`. O pedido vem de uma pagina (dado nao confiavel).
const VERSAO = 1;
// O que PODE ser pedido a pessoa, e como isso aparece no texto do pedido. Tudo que nao esta aqui (nem em LIBERADAS) e negado sem perguntar.
const PEDE = {
  media: "usar a câmera ou o microfone", geolocation: "saber a sua localização", notifications: "mostrar notificações",
  "clipboard-read": "ler o que você copiou", midi: "usar dispositivos MIDI",
};
const LIBERADAS = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock"]);   // nao expoem a pessoa

const origemDe = url => { try { const u = new URL(url); return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null; } catch { return null; } };

function textoPedido(origem, permissao, tipos) {
  let o = origem; try { o = new URL(origem).host; } catch { /* mostra como veio */ }
  let o_ = PEDE[permissao] || "usar um recurso do computador";
  if (permissao === "media" && Array.isArray(tipos)) {
    const v = tipos.includes("video"), a = tipos.includes("audio");
    o_ = v && a ? "usar a câmera e o microfone" : v ? "usar a câmera" : a ? "usar o microfone" : o_;
  }
  return `${o} quer ${o_}`;
}

// "allow" | "deny" | undefined (nunca decidido)
const decisao = (sites, origem, permissao) => sites[origem]?.[permissao];

// Le permissoes.json (pode ter sido editado ou corrompido): so origens http(s), permissoes conhecidas, valores allow/deny.
function limpaPermissoes(d) {
  const sites = {};
  if (!d || typeof d !== "object" || (d.versao !== undefined && d.versao !== VERSAO) || typeof d.sites !== "object" || d.sites === null) return sites;
  for (const [o, ps] of Object.entries(d.sites).slice(0, 2000)) {
    if (origemDe(o) !== o || typeof ps !== "object" || ps === null) continue;
    for (const [p, v] of Object.entries(ps)) if (p in PEDE && (v === "allow" || v === "deny")) (sites[o] ||= {})[p] = v;
  }
  return sites;
}
module.exports = { VERSAO, PEDE, LIBERADAS, origemDe, textoPedido, decisao, limpaPermissoes };
