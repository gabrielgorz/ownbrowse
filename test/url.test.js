const test = require("node:test");
const assert = require("node:assert");
const { resolve, permitida, validaAjustes, validaTeclas, limpaEstado, estadoFuturo } = require("../url.js");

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
  const bom = { versao: 1, espacos: [{ id: 1, nome: "Principal", cor: "#7c7cf5", fixas: [{ url: "https://a.com/", titulo: "A", favicon: "https://a.com/i.png" }] }], espacoAtivo: 1 };
  assert.deepEqual(limpaEstado(bom), bom);
  const sujo = { espacos: [{ id: 1, nome: "X", cor: "red", fixas: [] }, { id: 2, nome: "Y", cor: "#112233", fixas: [{ url: "javascript:1" }, { url: "file:///x" }, { url: "https://ok.com", favicon: "javascript:1" }] }], espacoAtivo: 99 };
  const r = limpaEstado(sujo);
  assert.equal(r.espacos.length, 1);                       // cor invalida some
  assert.deepEqual(r.espacos[0].fixas.map(f => f.url), ["https://ok.com/".replace(/\/$/, "")]);
  assert.equal(r.espacos[0].fixas[0].favicon, "");          // favicon que nao e http(s) e descartado
  assert.equal(r.espacoAtivo, 2);                           // ativo inexistente cai no primeiro
  assert.equal(limpaEstado(null), null);
  const { versao, ...semVersao } = bom;
  assert.deepEqual(limpaEstado(semVersao), bom);                          // arquivo antigo, sem o campo, e lido como versao 1
  assert.equal(limpaEstado({ ...bom, versao: 2 }), null);                 // de versao futura: nao interpreta
  assert.equal(limpaEstado({ ...bom, versao: "1" }), null);
  assert.ok(estadoFuturo({ versao: 99 }) && !estadoFuturo(bom) && !estadoFuturo(null));
  assert.equal(limpaEstado({ espacos: [] }), null);
});

const { gerarGuia, leCss, schemaAjustes, schemaTeclas } = require("../guia.js");
const { ACOES, ACOES_DESC, CAMPOS_AJUSTES } = require("../url.js");
const fs = require("node:fs"), path = require("node:path");
const css = fs.readFileSync(path.join(__dirname, "../shell/base.css"), "utf8");

test("guia: cita toda acao, todo campo e toda variavel do CSS (nada fica de fora)", () => {
  const g = gerarGuia({ home: "/x/navegador", acoes: ACOES_DESC, campos: CAMPOS_AJUSTES, css, versao: "t" });
  for (const a of ACOES) assert.ok(g.includes(`\`${a}\``), "acao " + a);
  for (const c of Object.keys(CAMPOS_AJUSTES)) assert.ok(g.includes(`\`${c}\``), "campo " + c);
  const { variaveis, seletores } = leCss(css);
  assert.ok(variaveis.length >= 8 && variaveis.some(v => v.nome === "--cor-espaco"));
  for (const v of variaveis) assert.ok(g.includes(v.nome), "variavel " + v.nome);
  assert.ok(seletores.includes("#paleta-caixa") && seletores.includes(".aba") && seletores.includes(".fav"));
  assert.ok(!seletores.some(s => /^\.\d/.test(s)), "numero decimal nao e seletor");
  assert.match(g, /Control\+Alt\+Shift\+Escape/);
});
test("defaults e esquemas ficam coerentes com o validador", () => {
  const dir = path.join(__dirname, "../defaults");
  const aj = JSON.parse(fs.readFileSync(path.join(dir, "ajustes.json"), "utf8"));
  assert.equal(validaAjustes(aj), null);
  for (const [k, c] of Object.entries(CAMPOS_AJUSTES)) assert.deepEqual(aj[k], c.padrao, "padrao de " + k + " difere do arquivo de defaults");
  assert.equal(require("../url.js").checaConfig(dir).length, 0);
  assert.equal(validaTeclas(JSON.parse(fs.readFileSync(path.join(dir, "teclas.json"), "utf8"))), null);
  assert.deepEqual(schemaTeclas(ACOES_DESC).additionalProperties.enum, ACOES);
  assert.deepEqual(Object.keys(schemaAjustes(CAMPOS_AJUSTES).properties), Object.keys(CAMPOS_AJUSTES));
});

const { buscaHistorico, apara, MAX } = require("../historico.js");
test("historico: busca por termos, recente primeiro, sem duplicar", () => {
  const e = [{ url: "https://a.com/x", titulo: "Receita de bolo", t: 1 }, { url: "https://b.com", titulo: "Bolo de cenoura", t: 3 }, { url: "https://a.com/x", titulo: "Receita de bolo", t: 5 }, { url: "https://c.com", titulo: "Carros", t: 9 }];
  assert.deepEqual(buscaHistorico(e, "bolo").map(x => x.url), ["https://a.com/x", "https://b.com"]);   // a.com mais recente (t=5) e uma vez so
  assert.deepEqual(buscaHistorico(e, "bolo cenoura").map(x => x.url), ["https://b.com"]);              // todos os termos
  assert.equal(buscaHistorico(e, "zzz").length, 0);
  assert.equal(buscaHistorico(e, "").length, 3);                                                         // sem termo: os mais recentes
  assert.equal(buscaHistorico(e, "", 2).length, 2);
});
test("historico: aparar mantem so os mais recentes", () => {
  const m = new Map(); for (let i = 0; i < MAX + 10; i++) m.set("https://x.com/" + i, { url: "https://x.com/" + i, titulo: "", t: i });
  apara(m);
  assert.equal(m.size, MAX); assert.ok(!m.has("https://x.com/0") && m.has("https://x.com/" + (MAX + 9)));
});

const { nomeSeguro, unico } = require("../downloads.js");
test("downloads: nome vindo do site nunca sai da pasta nem usa caracter proibido", () => {
  assert.equal(nomeSeguro("../../etc/passwd"), "passwd");
  assert.equal(nomeSeguro("C:\\Windows\\system32\\x.dll"), "x.dll");
  assert.equal(nomeSeguro('a<b>:"c|d?e*.txt'), "a_b___c_d_e_.txt");
  assert.equal(nomeSeguro("  ..oculto. "), "oculto");
  assert.equal(nomeSeguro("CON.txt"), "_CON.txt");
  assert.equal(nomeSeguro(""), "download");
  assert.equal(nomeSeguro("..."), "download");
  const longo = nomeSeguro("a".repeat(400) + ".pdf"); assert.ok(longo.length <= 150 && longo.endsWith(".pdf"));
});
test("downloads: nome repetido ganha (1), (2)", () => {
  const ja = new Set(["/d/a.txt", "/d/a (1).txt"]);
  assert.equal(unico("/d", "b.txt", p => ja.has(p)), "b.txt");
  assert.equal(unico("/d", "a.txt", p => ja.has(p)), "a (2).txt");
});

const { PEDE, LIBERADAS, origemDe, textoPedido, decisao, limpaPermissoes } = require("../permissoes.js");
test("permissoes: texto do pedido, origem e o que nunca pergunta", () => {
  assert.equal(origemDe("https://meet.google.com/abc?x=1"), "https://meet.google.com");
  assert.equal(origemDe("file:///etc/passwd"), null); assert.equal(origemDe("javascript:1"), null); assert.equal(origemDe("lixo"), null);
  assert.equal(textoPedido("https://meet.google.com", "media", ["video", "audio"]), "meet.google.com quer usar a câmera e o microfone");
  assert.equal(textoPedido("https://a.com", "media", ["audio"]), "a.com quer usar o microfone");
  assert.equal(textoPedido("https://a.com", "geolocation"), "a.com quer saber a sua localização");
  assert.ok(LIBERADAS.has("fullscreen") && !("fullscreen" in PEDE));          // o que e liberado nao pergunta
  assert.ok(!("openExternal" in PEDE) && !("mediaKeySystem" in PEDE));          // o que nao esta aqui e negado calado
});
test("permissoes: decisao guardada e limpeza do arquivo", () => {
  const sites = { "https://a.com": { media: "allow", geolocation: "deny" } };
  assert.equal(decisao(sites, "https://a.com", "media"), "allow"); assert.equal(decisao(sites, "https://a.com", "midi"), undefined); assert.equal(decisao(sites, "https://b.com", "media"), undefined);
  const sujo = { versao: 1, sites: { "https://ok.com": { media: "allow", exec: "allow", notifications: "talvez" }, "javascript:1": { media: "allow" }, "https://x.com/caminho": { media: "allow" }, "https://nulo.com": null } };
  assert.deepEqual(limpaPermissoes(sujo), { "https://ok.com": { media: "allow" } });   // permissao desconhecida, valor ruim, origem que nao e origem: tudo descartado
  assert.deepEqual(limpaPermissoes(null), {}); assert.deepEqual(limpaPermissoes({ versao: 9, sites: {} }), {});
});

const { limpaMarcadores, alterna } = require("../marcadores.js");
test("marcadores: alternar marca e desmarca, e so aceita pagina de verdade", () => {
  let r = alterna([], { url: "https://a.com/x", titulo: "A" }, 5); assert.equal(r.marcado, true); assert.equal(r.lista[0].url, "https://a.com/x");
  r = alterna(r.lista, { url: "https://b.com", titulo: "B" }, 6); assert.deepEqual(r.lista.map(x => x.url), ["https://b.com", "https://a.com/x"]);   // o mais novo primeiro
  r = alterna(r.lista, { url: "https://a.com/x", titulo: "A" }, 7); assert.equal(r.marcado, false); assert.deepEqual(r.lista.map(x => x.url), ["https://b.com"]);
  for (const ruim of ["about:blank", "file:///x", "javascript:1", ""]) assert.equal(alterna([], { url: ruim, titulo: "x" }, 1).marcado, false, ruim);
});
test("marcadores: limpeza do arquivo descarta lixo e repetidos", () => {
  const d = { versao: 1, itens: [{ url: "https://ok.com", titulo: "ok", t: 1 }, { url: "https://ok.com", titulo: "dup", t: 2 }, { url: "javascript:1", t: 3 }, { url: "file:///x", t: 4 }, { url: "https://sem-t.com" }, null, { url: 5, t: 1 }] };
  assert.deepEqual(limpaMarcadores(d), [{ url: "https://ok.com", titulo: "ok", t: 1 }]);
  assert.deepEqual(limpaMarcadores(null), []); assert.deepEqual(limpaMarcadores({ versao: 9, itens: [] }), []); assert.deepEqual(limpaMarcadores({ itens: "x" }), []);
});

const { API_INTERFACE, padroesAjustes, comPadroes, atalhosFaltando, escolheInterface, requisicaoDaInterface } = require("../camadas.js");
test("camadas: ajuste novo ganha o padrao sem reescrever o arquivo do usuario", () => {
  const usuario = { abas: "topo", tema: "claro" };   // arquivo antigo: nao tem dormir_apos_min nem historico
  const r = comPadroes(CAMPOS_AJUSTES, usuario);
  assert.equal(r.abas, "topo"); assert.equal(r.tema, "claro");                     // o que o usuario escolheu vale
  assert.equal(r.dormir_apos_min, 30); assert.equal(r.historico, true);            // o que faltava vem do padrao
  assert.deepEqual(usuario, { abas: "topo", tema: "claro" });                      // e o objeto/arquivo dele nao muda
  assert.deepEqual(Object.keys(padroesAjustes(CAMPOS_AJUSTES)), Object.keys(CAMPOS_AJUSTES));
});
test("barra_de_titulo: so aceita nativa ou propria", () => {
  const base = { abas: "arc", busca: "https://d.com/?q=%s", inicio: "https://d.com" };
  assert.equal(validaAjustes({ ...base, barra_de_titulo: "propria" }), null); assert.equal(validaAjustes({ ...base, barra_de_titulo: "nativa" }), null);
  assert.ok(validaAjustes({ ...base, barra_de_titulo: "escondida" }));
});
test("camadas: atalhos novos sao listados, nunca recolocados", () => {
  const padrao = { "CommandOrControl+T": "paleta-nova-aba", "CommandOrControl+F": "buscar-na-pagina", "CommandOrControl+W": "fechar-aba" };
  const usuario = { "CommandOrControl+T": "paleta-nova-aba", "Alt+W": "fechar-aba" };   // trocou W por Alt+W e nao tem o F
  assert.deepEqual(atalhosFaltando(padrao, usuario), [{ tecla: "CommandOrControl+F", acao: "buscar-na-pagina" }]);   // fechar-aba ja tem outra tecla: nao conta
  assert.deepEqual(atalhosFaltando(padrao, {}).length, 3); assert.deepEqual(atalhosFaltando({}, usuario), []);
});
test("camadas: so usa a interface do usuario se estiver inteira e na API certa", () => {
  const ok = { temDir: true, temIndex: true, manifesto: { api: API_INTERFACE } };
  assert.equal(escolheInterface(ok).usar, "usuario");
  assert.equal(escolheInterface({ temDir: false }).usar, "padrao"); assert.equal(escolheInterface({ temDir: false }).aviso, undefined);   // sem clone: nada a avisar
  for (const ruim of [{ ...ok, temIndex: false }, { ...ok, manifesto: null }, { ...ok, manifesto: { api: "1" } }, { ...ok, manifesto: { api: API_INTERFACE + 1 } }, { ...ok, manifesto: { api: API_INTERFACE - 1 } }]) {
    const r = escolheInterface(ruim); assert.equal(r.usar, "padrao"); assert.match(r.aviso, /pasta/);   // cai na padrao e diz por que, sem mexer no clone
  }
});
test("camadas: a interface nunca busca codigo na rede", () => {
  for (const u of ["file:///x/index.html", "data:text/css,a", "devtools://x", "blob:abc"]) assert.ok(requisicaoDaInterface(u, "script"), u);
  assert.ok(!requisicaoDaInterface("https://site.com/favicon.ico", "image"));      // nem imagem: os icones chegam prontos (data:)
  for (const [u, tipo] of [["https://evil.com/x.js", "script"], ["http://evil.com/x", "xhr"], ["https://evil.com/", "mainFrame"], ["https://evil.com/s.css", "stylesheet"], ["ws://evil.com", "webSocket"], ["ftp://x/y", "image"]]) assert.ok(!requisicaoDaInterface(u, tipo), u + " " + tipo);
});

const { LIMITE, mimeValido, paraDataUrl, chave, dataUrlOk } = require("../favicon.js");
test("favicon: so imagem de tipo conhecido, e so data: de imagem volta do cache", () => {
  assert.equal(mimeValido("image/png"), "image/png"); assert.equal(mimeValido("IMAGE/SVG+XML; charset=utf-8"), "image/svg+xml");
  for (const ruim of ["text/html", "application/javascript", "image/x-evil", "", undefined]) assert.equal(mimeValido(ruim), null, String(ruim));
  const d = paraDataUrl("image/png", Buffer.from([1, 2, 3])); assert.equal(d, "data:image/png;base64,AQID"); assert.ok(dataUrlOk(d));
  for (const ruim of ["https://x.com/i.png", "javascript:1", "data:text/html;base64,PHNjcmlwdD4=", "data:image/png,naobase64", 5, null, "data:image/png;base64," + "A".repeat(LIMITE * 2)]) assert.ok(!dataUrlOk(ruim), String(ruim).slice(0, 30));
  assert.equal(chave("https://a.com/i.ico").length, 40); assert.notEqual(chave("https://a.com/i.ico"), chave("https://b.com/i.ico"));
});

const P = require("../plugins.js");
const bom = { api: 0, id: "meu-tema", nome: "Meu Tema", versao: "1.0.0", licenca: "MIT", autor: "eu", permissoes: ["interface.estilo"], estilo: "estilo.css" };
test("plugins: manifesto bom passa limpo, e campos desconhecidos sao descartados", () => {
  const r = P.validaManifesto({ ...bom, malicioso: "x", exec: "rm -rf" });
  assert.ok(r.manifesto && !("malicioso" in r.manifesto) && !("exec" in r.manifesto)); assert.deepEqual(r.avisos, []);
  const cmd = P.validaManifesto({ api: 0, id: "abrir-hn", nome: "HN", versao: "0.1.0", permissoes: ["comandos", "abas.controlar"], codigo: "c.js", comandos: [{ id: "abrir", titulo: "Abrir HN" }] });
  assert.ok(cmd.manifesto); assert.ok(cmd.avisos.some(a => /licenca/.test(a)));   // sem licenca e sem autor: avisa, nao recusa
});
test("plugins: manifestos hostis ou incoerentes sao recusados com o motivo", () => {
  const recusa = (m, re) => { const r = P.validaManifesto(m); assert.ok(r.erro && re.test(r.erro), JSON.stringify(m).slice(0, 80) + " -> " + r.erro); };
  recusa(null, /objeto/); recusa([], /objeto/); recusa({ ...bom, api: 1 }, /api/);
  for (const id of ["A", "../x", "x", "com espaco", "a".repeat(41), "tema_x", ""]) recusa({ ...bom, id }, /id/);
  recusa({ ...bom, versao: "1" }, /versao/); recusa({ ...bom, nome: "  " }, /nome/); recusa({ ...bom, nome: "a\nb" }, /nome/);
  recusa({ ...bom, permissoes: ["terminal"] }, /desconhecida/); recusa({ ...bom, permissoes: ["paginas.js"] }, /desconhecida/); recusa({ ...bom, permissoes: "comandos" }, /permissoes/);
  for (const estilo of ["../x.css", "/etc/x.css", "a\\b.css", "x.js", ".git/x.css", "a/../b.css", "a b.css", "x.css\u0000"]) recusa({ ...bom, estilo }, /estilo/);
  recusa({ ...bom, permissoes: [] }, /interface\.estilo/);                                                                           // usa estilo sem declarar
  recusa({ api: 0, id: "ab", nome: "x", versao: "1.0.0", permissoes: ["comandos"], codigo: "c.js" }, /sem "comandos"/);                // codigo sem comandos
  recusa({ api: 0, id: "ab", nome: "x", versao: "1.0.0", permissoes: [], codigo: "c.js", comandos: [{ id: "a", titulo: "A" }] }, /comandos/); // comandos sem a permissao
  recusa({ api: 0, id: "ab", nome: "x", versao: "1.0.0", permissoes: ["comandos"], comandos: [{ id: "a", titulo: "A" }] }, /codigo/);
  recusa({ api: 0, id: "ab", nome: "x", versao: "1.0.0", permissoes: ["comandos"], codigo: "c.js", comandos: [{ id: "a", titulo: "A" }, { id: "a", titulo: "B" }] }, /único/);
});
test("plugins: caminho do plugin nunca escapa da pasta", () => {
  assert.equal(P.caminhoRelativoSeguro("a/b.css", ".css"), "a/b.css"); assert.equal(P.caminhoRelativoSeguro("../b.css", ".css"), null);
  const base = path.resolve("/tmp/plug");
  assert.equal(P.resolveDentro(base, "a/b.css"), path.join(base, "a", "b.css")); assert.equal(P.resolveDentro(base, "../fora.css"), null); assert.equal(P.resolveDentro(base, "a/../../fora"), null);
  assert.equal(P.resolveDentro(base, "/etc/passwd"), path.resolve("/etc/passwd").startsWith(base + path.sep) ? path.resolve("/etc/passwd") : null);
});
test("plugins: origem so pasta local ou https de git (nada de ssh, git://, file:, ext::, argumento disfarcado)", () => {
  assert.deepEqual(P.origemValida("https://github.com/a/b"), { tipo: "git", url: "https://github.com/a/b" });
  assert.equal(P.origemValida("/home/x/meu-plugin").tipo, "pasta");
  for (const ruim of ["http://github.com/a/b", "ssh://git@github.com/a/b", "git://github.com/a/b", "git@github.com:a/b.git", "file:///tmp/x", "ext::sh -c id", "--upload-pack=touch /tmp/pwn", "-c core.x=y", "https://u:p@github.com/a/b", "https://github.com/a b", "", "relativo/pasta", "javascript:1", "https://a.com/x\n--foo"]) assert.equal(P.origemValida(ruim), null, ruim);
  assert.equal(P.origemValida("file:///tmp/x", { permitirFile: true }).tipo, "git");   // so o teste liga isso
});
test("plugins: hash do conteudo muda com qualquer arquivo, e diff mostra o que mudou", () => {
  const e1 = [{ rel: "a.css", sha256: "11" }, { rel: "plugin.json", sha256: "22" }], h = P.hashConteudo(e1);
  assert.equal(P.hashConteudo([...e1].reverse()), h);                                  // ordem nao importa
  assert.notEqual(P.hashConteudo([{ rel: "a.css", sha256: "99" }, e1[1]]), h);         // arquivo alterado
  assert.notEqual(P.hashConteudo([...e1, { rel: "novo.js", sha256: "33" }]), h);       // arquivo novo
  assert.notEqual(P.hashConteudo([{ rel: "b.css", sha256: "11" }, e1[1]]), h);         // arquivo renomeado
  assert.equal(P.hashArquivo(Buffer.from("a")).length, 64);
  const antes = { manifesto: { versao: "1.0.0", permissoes: ["comandos"] }, arquivos: new Map([["a.js", "1"], ["b.js", "2"]]) };
  const depois = { manifesto: { versao: "1.1.0", permissoes: ["comandos", "abas.ler"] }, arquivos: new Map([["a.js", "9"], ["c.js", "3"]]) };
  assert.deepEqual(P.diffPlugin(antes, depois), { adicionados: ["c.js"], removidos: ["b.js"], alterados: ["a.js"], permissoesNovas: ["abas.ler"], permissoesRemovidas: [], versao: { de: "1.0.0", para: "1.1.0" } });
  assert.ok(P.limitesOk({ n: 10, bytes: 1000 })); assert.ok(!P.limitesOk({ n: 201, bytes: 1 })); assert.ok(!P.limitesOk({ n: 1, bytes: P.LIMITE_BYTES + 1 }));
});
test("plugins: lock lido do disco e limpo (pode ter sido editado)", () => {
  const h = "a".repeat(64);
  const ok = P.limpaLock({ versao: 1, plugins: { "meu-tema": { origem: "https://x/y", commit: "b".repeat(40), versao: "1.0.0", aprovadas: ["comandos", "terminal"], hash: h, ativo: false, instaladoEm: 5 } } });
  assert.deepEqual(ok.plugins["meu-tema"].aprovadas, ["comandos"]); assert.equal(ok.plugins["meu-tema"].ativo, false);     // permissao inventada some
  const sujo = P.limpaLock({ versao: 1, plugins: { "../x": { hash: h }, "bom-id": { hash: "curto" }, "outro-id": null, "ok-id": { hash: h, commit: "xyz" } } });
  assert.deepEqual(Object.keys(sujo.plugins), ["ok-id"]); assert.equal(sujo.plugins["ok-id"].commit, null); assert.equal(sujo.plugins["ok-id"].ativo, true);
  assert.deepEqual(P.limpaLock(null).plugins, {}); assert.deepEqual(P.limpaLock({ versao: 9, plugins: {} }).plugins, {});
  assert.equal(P.nivelMaisAlto(["comandos", "interface.estilo"]), "alto");
});
