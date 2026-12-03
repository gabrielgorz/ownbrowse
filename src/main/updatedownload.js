// Shared release transport. Bounded metadata/code packs go to memory; installers go to disk.
const { net } = require("electron");
const { Transform, Writable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const REDIRECT_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];
const parse = s => { try { return new URL(s); } catch { return null; } };
const hostOk = (u, test) => u && (u.protocol === "https:" && REDIRECT_HOSTS.includes(u.hostname) || local(u, test));
const local = (u, test) => test && u?.protocol === "http:" && u.hostname === "127.0.0.1";

function download(session, url, { max, timeout, redirect, signal, output, hash, exactLength = false }) {
  const transport = new AbortController();
  const stop = AbortSignal.any([transport.signal, AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
  return new Promise((resolve, reject) => {
    if (stop.aborted) return reject(stop.reason);
    const req = net.request({ url, session: session.fromPartition("update-check"), redirect: "manual", credentials: "omit", useSessionCookies: false });
    const abort = () => fail(stop.reason);
    const finish = () => stop.removeEventListener("abort", abort);
    let streaming = false;
    function fail(err) { finish(); transport.abort(err); req.abort(); if (!streaming) reject(err); }
    stop.addEventListener("abort", abort, { once: true });
    let hops = 0;
    req.on("redirect", (_status, _method, to) => {
      if (++hops > 5 || !redirect(to)) return fail(new Error("redirect refused"));
      req.followRedirect();
    });
    req.on("response", async res => {
      if (res.statusCode !== 200) return fail(new Error(`HTTP ${res.statusCode}`));
      const length = res.headers["content-length"], expected = length === undefined ? null : Number(length);
      if (expected !== null && (!Number.isSafeInteger(expected) || expected < 0 || expected > max)) return fail(new Error("invalid download size"));
      let size = 0;
      const limit = new Transform({ transform(chunk, _encoding, next) {
        size += chunk.length;
        if (size > max || (exactLength && expected !== null && size > expected)) return next(new Error("download too big"));
        hash?.update(chunk);
        next(null, chunk);
      } });
      const chunks = [];
      streaming = true;
      try {
        await pipeline(res, limit, output ? output() : new Writable({ write(chunk, _encoding, next) { chunks.push(chunk); next(); } }), { signal: stop });
        if (exactLength && (!size || (expected !== null && size !== expected))) throw new Error("invalid download size");
        finish();
        resolve(output ? undefined : Buffer.concat(chunks));
      } catch (e) { streaming = false; fail(e); }
    });
    req.on("error", fail);
    req.end();
  });
}
module.exports = { download, hostOk, local, parse };
