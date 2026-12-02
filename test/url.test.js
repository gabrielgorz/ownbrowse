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

const I = require("../importar.js");
const AGORA = Date.UTC(2026, 11, 1);
test("importar: datas dos outros navegadores viram milissegundos, e o absurdo vira 0", () => {
  const ms = Date.UTC(2024, 0, 17, 21, 20);
  assert.equal(I.webkitParaMs((ms + 11644473600000) * 1000, AGORA), ms);                 // Chrome: microssegundos desde 1601
  assert.equal(I.firefoxParaMs(ms * 1000, AGORA), ms);                                   // Firefox: microssegundos desde 1970
  assert.equal(I.arcParaMs((ms - 978307200000) / 1000, AGORA), ms);                      // Apple: segundos desde 2001
  for (const ruim of [0, -5, "abc", null, undefined, NaN, 1e30, (AGORA + 5 * 86400000 + 11644473600000) * 1000]) assert.equal(I.webkitParaMs(ruim, AGORA), 0, String(ruim));   // futuro distante, antes de 2000, lixo
  assert.equal(I.firefoxParaMs(86400000 * 1000, AGORA), 0);                              // 1970-01-02: antes de 2000
});
test("importar: so entra http(s), e titulo, URL e pasta sao limitados e limpos", () => {
  assert.ok(I.limpaEntrada({ url: "https://a.com/x", titulo: "A", t: 5 }));
  for (const u of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,<b>x", "chrome://settings", "about:blank", "ftp://x/y", "https://", "", null, 5, "https://a.com/" + "x".repeat(2000)]) assert.equal(I.limpaEntrada({ url: u, titulo: "x", t: 1 }), null, String(u).slice(0, 30));
  const e = I.limpaEntrada({ url: "https://a.com", titulo: "a\u0000b\nc" + "z".repeat(500), t: -1, pasta: "p\u0007q" });
  assert.ok(e.titulo.length <= 200 && !/[\u0000-\u001f]/.test(e.titulo + e.pasta)); assert.equal(e.t, 0);
});
test("importar: Chromium (marcadores com pastas, historico)", () => {
  const dia = (n) => String((Date.UTC(2024, 0, n) + 11644473600000) * 1000);
  const json = { roots: {
    bookmark_bar: { type: "folder", name: "Barra", children: [ { type: "url", name: "A", url: "https://a.com/", date_added: dia(1) }, { type: "folder", name: "Trabalho", children: [ { type: "url", name: "B", url: "https://b.com/", date_added: dia(2) }, { type: "folder", name: "Fundo", children: [{ type: "url", name: "C", url: "https://c.com/" }] } ] },
      { type: "url", name: "XSS", url: "javascript:alert(1)" }, { type: "url", name: "Dup", url: "https://a.com/" } ] },
    other: { type: "folder", name: "Outros", children: [{ type: "url", name: "D", url: "https://d.com/" }] }, synced: { type: "folder", name: "Cel", children: [] }, lixo: { type: "url", url: "https://nao-deve-entrar.com" } } };
  const r = I.chromiumMarcadores(json, AGORA);
  assert.deepEqual(r.map(x => x.url), ["https://a.com/", "https://b.com/", "https://c.com/", "https://d.com/"]);   // javascript: e repetido fora; raiz desconhecida ignorada
  assert.deepEqual(r.map(x => x.pasta), ["Barra de favoritos", "Barra de favoritos / Trabalho", "Barra de favoritos / Trabalho / Fundo", "Outros favoritos"]);
  assert.equal(r[0].t, Date.UTC(2024, 0, 1));
  assert.deepEqual(I.chromiumMarcadores(null), []); assert.deepEqual(I.chromiumMarcadores({ roots: "x" }), []); assert.deepEqual(I.chromiumMarcadores({ roots: { bookmark_bar: { type: "folder", children: "x" } } }), []);
  const fundo = { type: "folder", name: "n", children: [] }; let p = fundo; for (let i = 0; i < 50; i++) { const f = { type: "folder", name: "n", children: [] }; p.children.push(f); p = f; } p.children.push({ type: "url", name: "fundo", url: "https://fundo.com/" });
  assert.equal(I.chromiumMarcadores({ roots: { bookmark_bar: fundo } }, AGORA).length, 0);                          // profundidade absurda: ignorada, sem estourar a pilha
  const h = I.chromiumHistorico([{ url: "https://a.com/", title: "A", last_visit_time: (AGORA + 11644473600000 - 1000) * 1000 }, { url: "javascript:1", title: "x", last_visit_time: 1 }, { url: "https://b.com/", title: "B", last_visit_time: 0 }, { url: "https://a.com/", title: "dup", last_visit_time: (AGORA + 11644473600000 - 2000) * 1000 }], AGORA);
  assert.deepEqual(h.map(x => x.url), ["https://a.com/"]);                                                          // sem data valida e javascript: fora; repetido so uma vez
});
test("importar: Firefox (pastas, etiquetas fora) e historico", () => {
  const G = (id, parent, guid, title, type = 2, url, add) => ({ id, parent, guid, title, type, url, dateAdded: add });
  const t = Date.UTC(2024, 5, 1) * 1000;
  const linhas = [ G(1, 0, "root________", ""), G(2, 1, "menu________", "menu"), G(3, 1, "toolbar_____", "toolbar"), G(4, 1, "tags________", ""), G(5, 1, "unfiled_____", "unfiled"),
    G(10, 3, "pastaTrab___", "Trabalho"), G(11, 10, "x", "Doc", 1, "https://doc.com/", t), G(12, 3, "y", "Barra", 1, "https://barra.com/", t), G(13, 5, "z", "Solto", 1, "https://solto.com/", t),
    G(20, 4, "tagfolder___", "minha-tag"), G(21, 20, "w", "Repetido pela tag", 1, "https://doc.com/", t), G(22, 3, "v", "Mau", 1, "javascript:1", t), G(23, 3, "u", "sep", 3) ];
  const r = I.firefoxMarcadores(linhas, AGORA);
  assert.deepEqual(r.map(x => x.url).sort(), ["https://barra.com/", "https://doc.com/", "https://solto.com/"]);       // etiqueta nao repete, javascript: e separador fora
  assert.equal(r.find(x => x.url === "https://doc.com/").pasta, "Barra de favoritos / Trabalho"); assert.equal(r.find(x => x.url === "https://solto.com/").pasta, "Outros favoritos");
  const ciclo = [G(1, 2, "a", "a"), G(2, 1, "b", "b"), G(3, 1, "c", "c", 1, "https://c.com/", t)];
  assert.equal(I.firefoxMarcadores(ciclo, AGORA).length, 1);                                                          // pai em ciclo: nao trava
  assert.deepEqual(I.firefoxHistorico([{ url: "https://a.com/", title: "A", last_visit_date: Date.UTC(2025, 1, 1) * 1000 }, { url: "file:///x", title: "", last_visit_date: Date.UTC(2025, 1, 1) * 1000 }, { url: "https://nunca.com/", title: "", last_visit_date: null }], AGORA).map(x => x.url), ["https://a.com/"]);
});
test("importar: Arc tolerante (Markdown e JSON), sem depender da estrutura", () => {
  const md = "# Trabalho\n\n## Favoritos\n- [Docs](https://docs.com/a)\n- [Mau](javascript:alert(1))\n\n## Fixadas\n  - Pasta\n    - [Repo](https://git.com/x) e [Outro](https://o.com/)\n- https://solto.com/p).\n# Pessoal\n- [Dup](https://docs.com/a)\n";
  const r = I.arcMarkdown(md);
  assert.deepEqual(r.map(x => x.url), ["https://docs.com/a", "https://git.com/x", "https://o.com/", "https://solto.com/p"]);
  assert.deepEqual(r.map(x => x.pasta), ["Favoritos", "Fixadas", "Fixadas", "Fixadas"]);
  assert.deepEqual(I.arcMarkdown(""), []); assert.deepEqual(I.arcMarkdown(null), []);
  const json = { sidebar: { containers: [{}, { items: ["id1", { id: "id1", data: { tab: { savedURL: "https://a.com/", savedTitle: "A" } } }, "id2", { data: { tab: { savedURL: "javascript:1", savedTitle: "x" } } }, "id3", { data: { list: {} } }, "id4", { data: { tab: { savedURL: "https://a.com/", savedTitle: "dup" } } }] }] } };
  assert.deepEqual(I.arcJson(json, AGORA).map(x => x.url), ["https://a.com/"]);                                       // acha onde estiver; javascript: e repetido fora
  assert.deepEqual(I.arcJson(null), []); assert.deepEqual(I.arcJson("texto"), []); assert.deepEqual(I.arcJson([]), []);
  const fundo = {}; let p = fundo; for (let i = 0; i < 200; i++) { p.x = {}; p = p.x; } p.savedURL = "https://fundo.com/";
  assert.deepEqual(I.arcJson(fundo, AGORA), []);                                                                      // aninhamento absurdo: parado, sem estourar a pilha
});
test("importar: fusao nunca apaga nem altera o que ja existe, e importar duas vezes nao duplica", () => {
  const ja = [{ url: "https://a.com/", titulo: "Meu titulo", t: 5 }, { url: "https://b.com/", titulo: "B", t: 1 }];
  const r = I.fundeMarcadores(ja, [{ url: "https://a.com/", titulo: "outro", t: 99 }, { url: "https://novo1.com/", titulo: "n1", t: 10 }, { url: "https://novo2.com/", titulo: "n2", t: 20 }]);
  assert.deepEqual(r.lista.map(x => x.url), ["https://a.com/", "https://b.com/", "https://novo2.com/", "https://novo1.com/"]);   // os seus primeiro, intactos; novos por data
  assert.equal(r.lista[0].titulo, "Meu titulo"); assert.equal(r.adicionados, 2);
  assert.equal(I.fundeMarcadores(r.lista, [{ url: "https://novo1.com/", titulo: "n1", t: 10 }]).adicionados, 0);                  // segunda vez: nada novo
  const cheio = I.fundeMarcadores(ja, [{ url: "https://x.com/", titulo: "", t: 1 }, { url: "https://y.com/", titulo: "", t: 2 }], 3);
  assert.equal(cheio.lista.length, 3); assert.deepEqual(cheio.lista.slice(0, 2).map(x => x.url), ["https://a.com/", "https://b.com/"]); assert.equal(cheio.descartadosPorLimite, 1);   // o limite corta o importado, nunca o seu
  const mapa = new Map([["https://a.com/", { url: "https://a.com/", titulo: "", t: 100 }]]);
  const h = I.fundeHistorico(mapa, [{ url: "https://a.com/", titulo: "A", t: 50 }, { url: "https://a.com/", titulo: "A2", t: 200 }, { url: "https://b.com/", titulo: "B", t: 7 }]);
  assert.deepEqual(h, { adicionados: 1, atualizados: 1 }); assert.equal(mapa.get("https://a.com/").t, 200); assert.equal(mapa.get("https://a.com/").titulo, "A2");
  assert.deepEqual(I.amostra([{ url: "https://www.exemplo.com/segredo?token=1", titulo: "Painel" }, { url: "https://b.com/x", titulo: "" }]), ["Painel (exemplo.com)", "b.com"]);   // a amostra nunca mostra a URL inteira
});

const S = require("../selos.js");
test("selos: so vale o que foi selado com a chave, e qualquer mudanca invalida", () => {
  const k = S.novaChave(), k2 = S.novaChave(), obj = { versao: 1, plugins: { "a-b": { hash: "x", aprovadas: ["comandos"], ativo: true } } };
  assert.ok(S.chaveOk(k) && !S.chaveOk("curta") && !S.chaveOk(null)); assert.notEqual(k, k2);
  const selo = S.sela(k, obj);
  assert.ok(S.confere(k, obj, selo));
  assert.equal(S.sela(k, { plugins: obj.plugins, versao: 1 }), selo);                                    // ordem das chaves nao importa
  assert.ok(!S.confere(k2, obj, selo));                                                                  // outra chave (o agente nao a tem)
  const forjado = JSON.parse(JSON.stringify(obj)); forjado.plugins["a-b"].aprovadas.push("abas.controlar");
  assert.ok(!S.confere(k, forjado, selo));                                                               // permissao acrescentada
  const forjado2 = JSON.parse(JSON.stringify(obj)); forjado2.plugins["a-b"].hash = "recalculado-pelo-agente";
  assert.ok(!S.confere(k, forjado2, selo));                                                              // hash recalculado
  for (const ruim of [undefined, null, "", "abc", selo.slice(1), selo + "0", 5, {}]) assert.ok(!S.confere(k, obj, ruim), String(ruim));
  assert.ok(!S.confere("naochave", obj, selo));
  assert.equal(S.canonico({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
});

const AG = require("../agente.js");
test("agente: o pedido e validado antes de ir a qualquer lugar", () => {
  assert.equal(AG.validaPedido("  deixa o fundo mais escuro  ").pedido, "deixa o fundo mais escuro");
  assert.equal(AG.validaPedido("linha 1\r\nlinha 2").pedido, "linha 1\nlinha 2");                                   // quebra de linha vale
  for (const ruim of ["", "   ", null, undefined, 5, {}, "a".repeat(AG.MAX_PEDIDO + 1), "tem\u0000nulo", "tem\u0007sino", "esc\u001b[31m"]) assert.ok(AG.validaPedido(ruim).erro, String(ruim).slice(0, 20));
});
test("agente: o prompt leva o pedido como dado e as regras que protegem o usuario", () => {
  const p = AG.montaPrompt("quero o tema claro");
  assert.ok(p.includes('"""\nquero o tema claro\n"""') && p.includes("AGENTS.md") && p.includes("meus-plugins/<id>/") && p.includes("plugins.lock.json") && /NÃO tente instalar/.test(p) && /nunca diga que instalou/.test(p) && /diga isso com clareza/.test(p));
});
test("agente: o comando do Claude Code so le e edita arquivos, sem shell, sem sessao salva", () => {
  const a = AG.argvClaude();
  assert.equal(a[a.indexOf("--tools") + 1], "Read,Edit,Write,Glob,Grep");
  assert.ok(!a.join(" ").includes("Bash") && !a.includes("--dangerously-skip-permissions") && !a.includes("bypassPermissions"));   // nunca o modo perigoso
  assert.equal(a[a.indexOf("--permission-mode") + 1], "acceptEdits"); assert.ok(a.includes("--no-session-persistence") && a.includes("--setting-sources") && a.includes("-p"));
  assert.ok(!a.some(x => x.includes("quero")) && AG.comandoVisivel("/usr/bin/claude").startsWith("/usr/bin/claude -p "));       // o pedido nunca vira argumento
});
test("agente: diff das fotos, plugins novos e a camada que o agente pode mexer", () => {
  const antes = { "estilo.css": "1", "ajustes.json": "2", "plugins/x/a.js": "3" }, depois = { "estilo.css": "9", "ajustes.json": "2", "meus-plugins/novo-um/plugin.json": "4", "meus-plugins/novo-um/estilo.css": "5", "meus-plugins/Ruim/plugin.json": "6" };
  const d = AG.diffFotos(antes, depois);
  assert.deepEqual(d, { adicionados: ["meus-plugins/Ruim/plugin.json", "meus-plugins/novo-um/estilo.css", "meus-plugins/novo-um/plugin.json"], removidos: ["plugins/x/a.js"], alterados: ["estilo.css"] });
  assert.ok(AG.mudou(d) && !AG.mudou(AG.diffFotos(antes, antes)));
  assert.deepEqual(AG.pluginsNovos(d), ["novo-um"]);                                                                           // id invalido (maiuscula) nao conta
  for (const proibido of ["plugins.lock.json", "AGENTS.md", "CLAUDE.md", "schema", "referencia"]) assert.ok(!AG.CAMADA_USUARIO.includes(proibido), proibido);
  assert.equal(AG.relSeguro("/a/b", "/a/b/c/d.txt"), "c/d.txt"); assert.equal(AG.relSeguro("/a/b", "/a/x"), null); assert.equal(AG.relSeguro("/a/b", "/a/b"), null);
});

const TM = require("../terminais.js");
test("terminais: proposta valida e normalizada; comando e um PROGRAMA, nunca uma linha de shell", () => {
  assert.deepEqual(TM.validaProposta({ nome: " Claude ", comando: "claude", args: ["--resume"] }).perfil, { nome: "Claude", comando: "claude", args: ["--resume"], cwd: "~" });
  assert.ok(TM.validaProposta({ nome: "x", comando: "/usr/local/bin/meu-programa", cwd: "/tmp" }).perfil && TM.validaProposta({ nome: "w", comando: "C:\\Program Files\\App\\app.exe", cwd: "C:\\Users" }).perfil);
  const recusa = p => assert.ok(TM.validaProposta(p).erro, JSON.stringify(p).slice(0, 70));
  for (const c of ["rm -rf ~; echo", "sh -c 'id'", "claude && ls", "claude | tee x", "$(id)", "`id`", "a>b", "a<b", "a\nb", "claude\u0000", "", "   ", "x".repeat(301), "a*", "a?b", "a#b"]) recusa({ nome: "n", comando: c });
  for (const n of ["", "  ", "a".repeat(41), "tem\u0007sino", 5, null]) recusa({ nome: n, comando: "claude" });
  recusa({ nome: "n", comando: "claude", args: "--x" }); recusa({ nome: "n", comando: "claude", args: ["a", 5] }); recusa({ nome: "n", comando: "claude", args: Array(41).fill("a") }); recusa({ nome: "n", comando: "claude", args: ["a\nb"] });
  for (const cwd of ["relativo/pasta", "../x", "", 5, "x".repeat(301), "~\u0000"]) recusa({ nome: "n", comando: "claude", cwd });
  recusa(null); recusa([]); recusa("claude");
  assert.deepEqual(TM.validaProposta({ nome: "n", comando: "claude", args: ["--dir", "uma pasta com espaco", "'aspas'", "$HOME"] }).perfil.args, ["--dir", "uma pasta com espaco", "'aspas'", "$HOME"]);   // argumento pode ter o que quiser: nunca passa por shell
});
test("terminais: terminais.json (lista ou objeto) so entrega os validos, sem repetir nome e no maximo 20", () => {
  const r = TM.limpaPropostas({ terminais: [{ nome: "A", comando: "claude" }, { nome: "a", comando: "outro" }, { nome: "Mau", comando: "rm -rf /; x" }, null, { nome: "B", comando: "codex", args: ["--x"] }] });
  assert.deepEqual(r.validos.map(p => p.nome), ["A", "B"]); assert.equal(r.recusados.length, 3); assert.ok(r.recusados.some(x => /repetido/.test(x.motivo)) && r.recusados.some(x => /shell/.test(x.motivo)));
  assert.deepEqual(TM.limpaPropostas([{ nome: "L", comando: "x" }]).validos.length, 1);
  assert.equal(TM.limpaPropostas(Array.from({ length: 50 }, (_, i) => ({ nome: "n" + i, comando: "x" }))).validos.length, TM.MAX_PERFIS);
  assert.deepEqual(TM.limpaPropostas("texto").validos, []); assert.ok(TM.limpaPropostas("texto").recusados.length === 1); assert.deepEqual(TM.limpaPropostas(undefined), { validos: [], recusados: [] });
});
test("terminais: a aprovacao vale so para o comando EXATO (mudar qualquer parte pede aprovar de novo)", () => {
  const p = { nome: "Claude", comando: "claude", args: ["--a"], cwd: "~" }, ap = [{ id: "i", nome: "Claude", proposto: { comando: "claude", args: ["--a"], cwd: "~" }, comando: "/usr/bin/claude", args: ["--a"], cwd: "~" }];
  assert.equal(TM.estadoDaProposta(ap, p).estado, "aprovado");
  for (const mudanca of [{ comando: "outro" }, { args: ["--a", "--perigoso"] }, { args: [] }, { cwd: "/" }]) assert.equal(TM.estadoDaProposta(ap, { ...p, ...mudanca }).estado, "mudou", JSON.stringify(mudanca));
  assert.equal(TM.estadoDaProposta(ap, { ...p, nome: "Outro" }).estado, "nova");
  assert.equal(TM.idDe({ comando: "a", args: ["x"], cwd: "~" }), TM.idDe({ cwd: "~", args: ["x"], comando: "a" }));                    // ordem das chaves nao importa
  assert.notEqual(TM.idDe({ comando: "a", args: ["x"], cwd: "~" }), TM.idDe({ comando: "a", args: ["y"], cwd: "~" }));
});
test("terminais: o comando e iniciado SEM shell interpretando (programa e argumentos viram argv)", () => {
  const u = TM.comoIniciar({ plataforma: "darwin", shell: "/bin/zsh", programa: "/usr/bin/claude", args: ["--x", "a b; rm -rf ~", "$(id)"] });
  assert.equal(u.arquivo, "/bin/zsh"); assert.deepEqual(u.args.slice(0, 4), ["-l", "-i", "-c", 'exec "$0" "$@"']);
  assert.deepEqual(u.args.slice(4), ["/usr/bin/claude", "--x", "a b; rm -rf ~", "$(id)"]);                                              // o texto perigoso e DADO (argv), nao codigo
  assert.ok(!u.args[3].includes("rm") && !u.args[3].includes("claude"));                                                                // o unico texto de shell e fixo
  assert.deepEqual(TM.comoIniciar({ plataforma: "linux", shell: "/bin/bash", programa: "/bin/bash", args: [], ehShell: true }), { arquivo: "/bin/bash", args: ["-l"] });
  assert.deepEqual(TM.comoIniciar({ plataforma: "win32", shell: "cmd.exe", programa: "C:\\x\\a.exe", args: ["/k"] }), { arquivo: "C:\\x\\a.exe", args: ["/k"] });
  assert.equal(TM.expandeCwd("~", "/h"), "/h"); assert.equal(TM.expandeCwd("~/p", "/h"), path.join("/h", "p")); assert.equal(TM.expandeCwd("/abs", "/h"), "/abs");
  assert.equal(TM.shellDoSistema({ plataforma: "darwin", env: { SHELL: "/bin/fish" }, existe: () => true }), "/bin/fish"); assert.equal(TM.shellDoSistema({ plataforma: "darwin", env: { SHELL: "relativo" }, existe: () => true }), "/bin/zsh");
  assert.equal(TM.shellDoSistema({ plataforma: "linux", env: {}, existe: () => false }), "/bin/bash"); assert.equal(TM.shellDoSistema({ plataforma: "win32", env: { ComSpec: "C:\\W\\cmd.exe" }, existe: () => true }), "C:\\W\\cmd.exe");
  assert.deepEqual(TM.integrados({ shell: "/bin/zsh", temClaude: false }).map(p => p.nome), ["Shell do sistema"]); assert.deepEqual(TM.integrados({ shell: "/bin/zsh", temClaude: true }).map(p => p.nome), ["Shell do sistema", "Claude Code"]);
});

const BO = require("../boosts.js");
const b0 = { nome: "Leitura", sites: ["Exemplo.com", "*.wikipedia.org"], css: "body { max-width: 70ch; margin: auto; } /* ok */ a { color: #06c }" };
test("boosts: proposta valida e normalizada (sites em minusculo, sem repetir)", () => {
  assert.deepEqual(BO.validaProposta({ ...b0, nome: " Leitura ", sites: ["Exemplo.com", "exemplo.com"] }).boost, { nome: "Leitura", sites: ["exemplo.com"], css: b0.css });
  assert.deepEqual(BO.validaProposta({ ...b0, sites: ["localhost", "127.0.0.1"] }).boost.sites, ["localhost", "127.0.0.1"]);
  assert.ok(BO.validaProposta({ nome: "i", sites: ["a.b.co.uk"], css: "p{background:url(data:image/png;base64,AAA)}" }).boost);
});
test("boosts: so CSS visual e local; tudo o que le dados, carrega de fora ou roda codigo e recusado", () => {
  const ruim = css => assert.ok(BO.validaProposta({ ...b0, css }).erro, String(css).slice(0, 60));
  for (const css of ["@import 'https://x.com/a.css';", "@IMPORT url(x)", 'input[value^="a"] { background: url(https://evil.example/a) }', "a{background:url( 'http://e/x' )}", "a{background:URL(//e/x)}", "a{background:u\\72l(http://e/x)}",
    "a{background:image-set('http://e/x' 1x)}", "@font-face{font-family:x;src:local(y)}", "a{width:expression(alert(1))}", "a{behavior:url(x.htc)}", "a{-moz-binding:x}", "a{background:url(javascript:alert(1))}",
    "</style><script>alert(1)</script>", "a{}<!--", "a{ x: \u0000 }", "", "   ", "x".repeat(BO.MAX_CSS + 1), 5, null]) ruim(css);
  ruim("/* esconde */ @import/**/'https://e/a.css';");        // comentario no meio nao esconde a palavra
});
test("boosts: nome e sites validados (sem esquema, porta, caminho, coringa solto)", () => {
  const ruim = p => assert.ok(BO.validaProposta({ ...b0, ...p }).erro, JSON.stringify(p).slice(0, 70));
  for (const n of ["", "  ", "a".repeat(41), "a\nb", 5]) ruim({ nome: n });
  for (const s of ["https://exemplo.com", "exemplo.com/x", "exemplo.com:8080", "*", "*.com", "com", "*exemplo.com", "exe mplo.com", "-a.com", "a..com", "*.localhost", "*.127.0.0.1", "1.2.3", "[::1]", "", 5]) ruim({ sites: [s] });
  ruim({ sites: [] }); ruim({ sites: "exemplo.com" }); ruim({ sites: Array.from({ length: 11 }, (_, i) => `s${i}.com`) });
  assert.ok(BO.validaProposta(null).erro && BO.validaProposta([]).erro && BO.validaProposta("x").erro);
});
test("boosts: boosts.json (lista ou objeto) entrega so os validos, sem repetir nome e no maximo 30", () => {
  const r = BO.limpaPropostas({ boosts: [b0, { ...b0, nome: "leitura" }, { ...b0, nome: "Mau", css: "@import 'x';" }, null, { ...b0, nome: "Outro" }] });
  assert.deepEqual(r.validos.map(b => b.nome), ["Leitura", "Outro"]); assert.equal(r.recusados.length, 3);
  assert.equal(BO.limpaPropostas([b0]).validos.length, 1); assert.deepEqual(BO.limpaPropostas(undefined), { validos: [], recusados: [] }); assert.equal(BO.limpaPropostas("texto").recusados.length, 1);
  assert.equal(BO.limpaPropostas(Array.from({ length: 60 }, (_, i) => ({ ...b0, nome: "n" + i }))).validos.length, BO.MAX_BOOSTS);
});
test("boosts: o site casa por host exato ou *.dominio, so em http(s)", () => {
  assert.ok(BO.casaSite("exemplo.com", "EXEMPLO.com") && !BO.casaSite("exemplo.com", "www.exemplo.com") && !BO.casaSite("exemplo.com", "exemplo.com.evil.io") && !BO.casaSite("exemplo.com", "meuexemplo.com"));
  assert.ok(BO.casaSite("*.exemplo.com", "www.exemplo.com") && BO.casaSite("*.exemplo.com", "a.b.exemplo.com") && !BO.casaSite("*.exemplo.com", "exemplo.com") && !BO.casaSite("*.exemplo.com", "xexemplo.com") && !BO.casaSite("*.exemplo.com", "exemplo.com.evil.io"));
  const ap = [{ nome: "A", id: "i", sites: ["exemplo.com"], css: "a{}" }, { nome: "B", id: "j", sites: ["*.exemplo.com", "outro.org"], css: "b{}" }];
  assert.equal(BO.cssParaUrl(ap, "https://exemplo.com/p?q=1"), "a{}"); assert.equal(BO.cssParaUrl(ap, "http://www.exemplo.com/"), "b{}"); assert.equal(BO.cssParaUrl(ap, "https://x.outro.org/") , "");
  assert.equal(BO.cssParaUrl(ap, "https://outro.org/"), "b{}"); assert.equal(BO.cssParaUrl(ap, "file:///etc/hosts"), ""); assert.equal(BO.cssParaUrl(ap, "about:blank"), ""); assert.equal(BO.cssParaUrl(ap, "terminal:Claude"), ""); assert.equal(BO.cssParaUrl(ap, "lixo"), "");
  assert.equal(BO.cssParaUrl(ap, "https://evil.io/exemplo.com"), "");  assert.equal(BO.cssParaUrl(ap, "https://exemplo.com@evil.io/"), "");
});
test("boosts: a aprovacao vale so para o CSS e os sites EXATOS (mudar qualquer parte pede aprovar de novo)", () => {
  const p = BO.validaProposta(b0).boost, ap = [{ nome: p.nome, id: BO.idDe(p), sites: p.sites, css: p.css }];
  assert.equal(BO.estadoDaProposta(ap, p).estado, "aprovado");
  assert.equal(BO.estadoDaProposta(ap, { ...p, css: p.css + " " }).estado, "mudou"); assert.equal(BO.estadoDaProposta(ap, { ...p, sites: [...p.sites, "bank.com"] }).estado, "mudou"); assert.equal(BO.estadoDaProposta(ap, { ...p, nome: "Outro" }).estado, "nova");
  assert.equal(BO.idDe({ sites: ["a.com"], css: "x" }), BO.idDe({ css: "x", sites: ["a.com"] })); assert.notEqual(BO.idDe({ sites: ["a.com"], css: "x" }), BO.idDe({ sites: ["b.com"], css: "x" }));
});

const AQ = require("../arquivo.js");
test("arquivo: so abas soltas, de pagina, http(s) e paradas ha tempo (nunca a ativa, fixa, terminal, divisao, carregando, com som)", () => {
  const H = 3600000, agora = 100 * H, base = { fixa: false, carregando: false, url: "https://a.com/", ultimoUso: agora - 30 * H };
  const abas = [{ ...base, id: 1 }, { ...base, id: 2, fixa: true }, { ...base, id: 3, tipo: "terminal", url: "terminal:x" }, { ...base, id: 4 }, { ...base, id: 5 }, { ...base, id: 6, carregando: true }, { ...base, id: 7, ultimoUso: agora - 2 * H },
    { ...base, id: 8, url: "about:blank" }, { ...base, id: 9, url: "file:///etc/passwd" }, { ...base, id: 10 }, { ...base, id: 11, tipo: "pagina" }];
  const r = AQ.escolheParaArquivar(abas, { agora, horas: 24, ativa: 4, divisao: [5], tocando: a => a.id === 10 }).map(a => a.id);
  assert.deepEqual(r, [1, 11]);
  assert.deepEqual(AQ.escolheParaArquivar(abas, { agora, horas: 0, ativa: 4 }), []); assert.deepEqual(AQ.escolheParaArquivar(abas, { agora, horas: -1, ativa: 4 }), []); assert.deepEqual(AQ.escolheParaArquivar(abas, { agora, horas: NaN, ativa: 4 }), []);
  assert.deepEqual(AQ.escolheParaArquivar(abas, { agora, horas: 24 * 365, ativa: 4 }), []);
});
test("arquivo: o que vem do disco e dado: so http(s), titulo limpo, no maximo 500", () => {
  const r = AQ.limpaArquivo({ abas: [{ url: "https://a.com/", titulo: "A\u0007\nB", em: 5 }, { url: "javascript:alert(1)", titulo: "x", em: 1 }, { url: "file:///etc/passwd", titulo: "x", em: 1 }, { url: "https://b.com/", titulo: 7, em: 2 }, { url: 5, em: 1 }, null, { url: "https://c.com/", titulo: "sem data" }, { url: "https://d.com/", titulo: "t".repeat(500), em: 3 }] });
  assert.deepEqual(r.map(x => x.url), ["https://a.com/", "https://b.com/", "https://d.com/"]); assert.equal(r[0].titulo, "A  B"); assert.equal(r[1].titulo, "7"); assert.equal(r[2].titulo.length, 200);
  assert.deepEqual(AQ.limpaArquivo(null), []); assert.deepEqual(AQ.limpaArquivo({ abas: "x" }), []); assert.equal(AQ.limpaArquivo({ abas: Array.from({ length: 900 }, (_, i) => ({ url: `https://s${i}.com/`, em: i })) }).length, AQ.MAX_ARQUIVO);
});
test("arquivo: acrescentar poe a mais nova na frente, sem repetir endereco e com limite", () => {
  const r = AQ.adiciona([{ url: "https://a.com/", titulo: "velha", em: 1 }, { url: "https://b.com/", titulo: "b", em: 2 }], [{ url: "https://a.com/", titulo: "nova", em: 9 }, { url: "https://c.com/", titulo: "", em: 8 }]);
  assert.deepEqual(r.map(x => [x.url, x.titulo]), [["https://a.com/", "nova"], ["https://c.com/", "https://c.com/"], ["https://b.com/", "b"]]);
  assert.equal(AQ.adiciona(Array.from({ length: 500 }, (_, i) => ({ url: `https://s${i}.com/`, titulo: "t", em: i })), [{ url: "https://novo.com/", titulo: "n", em: 1 }]).length, 500);
});

const NT = require("../notas.js");
test("notas: so nomes que o proprio navegador gera (nada de caminho, .. ou extensao diferente)", () => {
  for (const n of ["20261202-101530.md", "20261202-101530-ideia-boa.md", "20261202-101530-a-2.md"]) assert.ok(NT.nomeValido(n), n);
  for (const n of ["../x.md", "../../etc/passwd", "20261202-101530.md/../../x", "a/20261202-101530.md", "20261202-101530.txt", "20261202-101530.md\u0000", "x.md", "", ".removidas", "20261202-101530-A.md", "20261202-101530--a.md", "20261202-101530-a-.md", 5, null, "20261202-101530-" + "a".repeat(200) + ".md"]) assert.ok(!NT.nomeValido(n), String(n));
});
test("notas: nome a partir do texto (sem acento, sem simbolo, sem repetir)", () => {
  const t = new Date(2026, 11, 2, 9, 5, 7).getTime();
  assert.equal(NT.nomeDoArquivo("Ideia: açúcar & café!", t), "20261202-090507-ideia-acucar-cafe.md"); assert.equal(NT.nomeDoArquivo("???", t), "20261202-090507.md");
  assert.equal(NT.nomeDoArquivo("x", t, n => n === "20261202-090507-x.md"), "20261202-090507-x-2.md"); assert.ok(NT.nomeValido(NT.nomeDoArquivo("../../etc/passwd; rm -rf ~", t)));
  assert.ok(NT.nomeDoArquivo("a".repeat(500), t).length < 80 && NT.nomeValido(NT.nomeDoArquivo("a".repeat(500), t)));
});
test("notas: texto limpo e limitado; titulo; pagina so http(s)", () => {
  assert.equal(NT.limpaTexto("a\u0007b\r\nc\u0000"), "ab\nc"); assert.equal(NT.limpaTexto(5), ""); assert.equal(NT.limpaTexto("x".repeat(NT.MAX_TEXTO + 50)).length, NT.MAX_TEXTO);
  assert.equal(NT.tituloDe("\n\n## Meu titulo\ncorpo"), "Meu titulo"); assert.equal(NT.tituloDe(""), "(sem texto)"); assert.equal(NT.tituloDe("t".repeat(300)).length, 80);
  assert.equal(NT.montaNota("   ", null), ""); assert.equal(NT.montaNota("oi", null), "oi");
  assert.equal(NT.montaNota("oi", { url: "https://a.com/x", titulo: "A\nB" }), "oi\n\n---\nPágina: A B\nhttps://a.com/x");
  for (const url of ["javascript:alert(1)", "file:///etc/passwd", "about:blank", 5, undefined]) assert.equal(NT.montaNota("oi", { url, titulo: "t" }), "oi", String(url));
  const ns = [{ titulo: "Compras", texto: "leite e pao" }, { titulo: "Ideia", texto: "um navegador" }];
  assert.deepEqual(NT.busca(ns, "PAO").map(n => n.titulo), ["Compras"]); assert.equal(NT.busca(ns, "").length, 2); assert.equal(NT.busca(ns, "zzz").length, 0);
});

test("plugins: paineis (paginas .html do proprio plugin) exigem a permissao e caminho seguro", () => {
  const base = { api: 0, id: "meu-painel", nome: "Painel", versao: "1.0.0", permissoes: ["paineis"], paineis: [{ id: "notas", titulo: "Minhas notas", arquivo: "painel/index.html" }] };
  const ok = P.validaManifesto(base); assert.ok(ok.manifesto && !ok.avisos.some(a => /paineis/.test(a)), JSON.stringify(ok)); assert.deepEqual(ok.manifesto.paineis, base.paineis);
  assert.ok(P.validaManifesto({ ...base, permissoes: [] }).erro, "sem a permissao");
  for (const arquivo of ["../x.html", "/etc/x.html", "a\\b.html", "x.js", "x", "a/../b.html", ".git/x.html", "a b.html", ""]) assert.ok(P.validaManifesto({ ...base, paineis: [{ id: "a", titulo: "t", arquivo }] }).erro, arquivo);
  for (const p of [{ id: "A", titulo: "t", arquivo: "a.html" }, { id: "a", titulo: "", arquivo: "a.html" }, { id: "a", arquivo: "a.html" }, null]) assert.ok(P.validaManifesto({ ...base, paineis: [p] }).erro, JSON.stringify(p));
  assert.ok(P.validaManifesto({ ...base, paineis: [base.paineis[0], base.paineis[0]] }).erro, "id repetido"); assert.ok(P.validaManifesto({ ...base, paineis: Array.from({ length: 6 }, (_, i) => ({ id: "p" + i, titulo: "t", arquivo: "a.html" })) }).erro, "mais de 5");
  assert.ok(P.validaManifesto({ ...base, paineis: "x" }).erro);
  assert.ok(P.validaManifesto({ ...base, paineis: undefined }).manifesto.avisos === undefined && P.validaManifesto({ ...base, paineis: undefined }).avisos.some(a => /pede "paineis"/.test(a)));
});
