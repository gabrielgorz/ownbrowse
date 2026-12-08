// The local xterm document gets only its parent's terminal data channel.
(() => {
  const origin = "ownbrowse://shell";
  const send = (type, fields) => parent.postMessage({type, ...fields}, origin);
  let data, exit, ready;
  window.term = {
    input: text => send("input", {text}), size: (cols, rows) => send("resize", {cols, rows}),
    onData: fn => { data = fn; }, onExit: fn => { exit = fn; },
    ready: () => new Promise(resolve => { ready = resolve; send("ready"); }),
  };
  addEventListener("message", event => {
    if (event.source !== parent || event.origin !== origin) return;
    const message = event.data;
    if (message?.type === "init" && ready) {
      ready({title:message.title, buffer:message.text, exited:message.exited});
      ready = null;
    } else if (message?.type === "data") data?.(message.text);
    else if (message?.type === "exit") exit?.(message.code);
  });
})();
