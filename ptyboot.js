// Carrega o node-pty (modulo nativo) com as correcoes que o empacotamento exige, e prova que ele funciona.
// Usado pelo terminal (terminalhost.js) e pelo comando `--probar-pty`, que roda no app empacotado e no CI de cada sistema.
const fs = require("node:fs");
const path = require("node:path");

// O pacote do node-pty traz o `spawn-helper` SEM permissao de execucao (macOS/Linux): sem isto o terminal falha com "posix_spawnp failed".
// Em um app empacotado o binario fica em app.asar.unpacked (o asar nao guarda executaveis).
function garanteHelper() {
  if (process.platform === "win32") return [];
  const base = path.dirname(require.resolve("node-pty/package.json")).replace("app.asar", "app.asar.unpacked");
  const feitos = [];
  for (const dir of [path.join(base, "prebuilds", `${process.platform}-${process.arch}`), path.join(base, "build", "Release")]) {
    const h = path.join(dir, "spawn-helper");
    try { if (fs.existsSync(h)) { fs.chmodSync(h, 0o755); feitos.push(h); } } catch { /* sem permissao para mudar: o spawn dira o motivo */ }
  }
  return feitos;
}
function carrega() { garanteHelper(); return require("node-pty"); }

// Prova de ponta a ponta: um comando que sai com codigo conhecido, e um shell interativo em que se escreve e se le.
async function prova() {
  const linhas = []; let ok = true;
  const passo = (nome, cond, extra = "") => { ok = ok && cond; linhas.push(`  ${cond ? "ok    " : "FALHOU"}  ${nome}${extra ? " (" + extra + ")" : ""}`); };
  try {
    const t0 = Date.now(), pty = carrega(), win = process.platform === "win32";
    passo("carrega o modulo nativo", true, `${Date.now() - t0} ms, ${process.platform}-${process.arch}`);
    const shell = win ? "cmd.exe" : "/bin/sh", opc = { name: "xterm-256color", cols: 80, rows: 24, cwd: require("node:os").homedir(), env: process.env };
    let saida = ""; const p = pty.spawn(shell, win ? ["/c", "echo ola-do-pty & exit 3"] : ["-c", "echo ola-do-pty; exit 3"], opc);
    p.onData(d => { saida += d; });
    const codigo = await Promise.race([new Promise(r => p.onExit(e => r(e.exitCode))), new Promise(r => setTimeout(() => r("tempo esgotado"), 10000))]);
    passo("roda um comando num pty e devolve o codigo de saida (3)", codigo === 3 && saida.includes("ola-do-pty"), `codigo ${codigo}`);
    const q = pty.spawn(shell, [], opc); let o2 = ""; q.onData(d => { o2 += d; });
    await new Promise(r => setTimeout(r, 700)); q.write(win ? "echo interativo-ok\r" : "echo interativo-ok\n");
    await new Promise(r => setTimeout(r, 900)); q.resize(120, 30);
    const saiu = new Promise(r => q.onExit(() => r(true)));
    q.kill();
    await Promise.race([saiu, new Promise(r => setTimeout(r, 5000))]);   // espera o terminal terminar DE VERDADE: encerrar o app com uma operacao nativa pendente derrubava o processo (SIGABRT)
    await new Promise(r => setTimeout(r, 200));
    passo("shell interativo: escreve, le, redimensiona e encerra", o2.includes("interativo-ok"));
  } catch (e) { passo("pty funciona", false, e.message.split("\n")[0]); }
  return { ok, linhas };
}
module.exports = { carrega, garanteHelper, prova };
