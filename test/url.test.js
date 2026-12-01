const test = require("node:test");
const assert = require("node:assert");
const { resolve, permitida, validaAjustes, validaTeclas, limpaEstado } = require("../url.js");

test("resolve: dominio, busca, esquema perigoso", () => {
  assert.equal(resolve("github.com"), "https://github.com/");
  assert.equal(resolve("localhost:3000/x"), "http://localhost:3000/x");
  assert.equal(resolve("https://a.com/p?q=1"), "https://a.com/p?q=1");
  assert.match(resolve("receita de bolo"), /^https:\/\/duckduckgo\.com\/\?q=receita%20de%20bolo$/);
  assert.equal(resolve("claude", "https://x.test/?q=%s"), "https://x.test/?q=claude");   // palavra solta e busca, nao dominio
  for (const ruim of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,<b>x", "chrome://settings", ""]) assert.equal(resolve(ruim), null, ruim);
});
test("permitida so http(s) e about:blank", () => {
  assert.ok(permitida("https://a.com") && permitida("http://a.com") && permitida("about:blank"));
  assert.ok(!permitida("file:///x") && !permitida("javascript:1") && !permitida("lixo"));
});
test("valida config", () => {
  assert.equal(validaAjustes({ abas: "topo", busca: "https://d.com/?q=%s", inicio: "https://d.com" }), null);
  assert.equal(validaAjustes({ abas: "topo", busca: "https://d.com/?q=%s", inicio: "https://d.com", dormir_apos_min: 30 }), null);
  assert.ok(validaAjustes({ abas: "topo", busca: "https://d.com/?q=%s", inicio: "https://d.com", dormir_apos_min: "30" }));
  assert.ok(validaAjustes({ abas: "lateral", busca: "https://d.com/?q=%s", inicio: "https://d.com" }));
  assert.ok(validaAjustes({ abas: "arc", busca: "javascript:%s", inicio: "https://d.com" }));
  assert.equal(validaTeclas({ "CommandOrControl+T": "nova-aba" }), null);
  assert.ok(validaTeclas({ "CommandOrControl+T": "formatar-disco" }));
  assert.ok(validaTeclas({ "T": "nova-aba" }));
});
test("limpaEstado: aceita o bom, descarta lixo e esquema perigoso", () => {
  const bom = { espacos: [{ id: 1, nome: "Principal", cor: "#7c7cf5", fixas: [{ url: "https://a.com/", titulo: "A", favicon: "https://a.com/i.png" }] }], espacoAtivo: 1 };
  assert.deepEqual(limpaEstado(bom), bom);
  const sujo = { espacos: [{ id: 1, nome: "X", cor: "red", fixas: [] }, { id: 2, nome: "Y", cor: "#112233", fixas: [{ url: "javascript:1" }, { url: "file:///x" }, { url: "https://ok.com", favicon: "javascript:1" }] }], espacoAtivo: 99 };
  const r = limpaEstado(sujo);
  assert.equal(r.espacos.length, 1);                       // cor invalida some
  assert.deepEqual(r.espacos[0].fixas.map(f => f.url), ["https://ok.com/".replace(/\/$/, "")]);
  assert.equal(r.espacos[0].fixas[0].favicon, "");          // favicon que nao e http(s) e descartado
  assert.equal(r.espacoAtivo, 2);                           // ativo inexistente cai no primeiro
  assert.equal(limpaEstado(null), null);
  assert.equal(limpaEstado({ espacos: [] }), null);
});
