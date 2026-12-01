const test = require("node:test");
const assert = require("node:assert");
const { resolve, permitida, validaAjustes, validaTeclas } = require("../url.js");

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
  assert.ok(validaAjustes({ abas: "esquerda", busca: "https://d.com/?q=%s", inicio: "https://d.com" }));
  assert.ok(validaAjustes({ abas: "topo", busca: "javascript:%s", inicio: "https://d.com" }));
  assert.equal(validaTeclas({ "CommandOrControl+T": "nova-aba" }), null);
  assert.ok(validaTeclas({ "CommandOrControl+T": "formatar-disco" }));
  assert.ok(validaTeclas({ "T": "nova-aba" }));
});
