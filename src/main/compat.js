// Site compatibility: a Chrome-shaped user agent and client hints, so sites do not treat the browser as embedded. Pure (tested with `npm test`).
const major = chrome => String(chrome).split(".")[0];
const OS = { darwin: "Macintosh; Intel Mac OS X 10_15_7", win32: "Windows NT 10.0; Win64; x64", linux: "X11; Linux x86_64" };   // Chrome freezes these tokens (UA reduction)

function buildUserAgent({ chrome, platform, arch }) {
  const os = platform === "linux" && (arch === "arm64" || arch === "aarch64") ? "X11; Linux aarch64" : OS[platform] || OS.linux;
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major(chrome)}.0.0.0 Safari/537.36`;
}

function clientHints({ chrome, platform }) {
  const v = major(chrome);
  return {
    "Sec-CH-UA": `"Chromium";v="${v}", "Google Chrome";v="${v}", "Not.A/Brand";v="99"`,
    "Sec-CH-UA-Mobile": "?0",
    "Sec-CH-UA-Platform": `"${{ darwin: "macOS", win32: "Windows" }[platform] || "Linux"}"`,
  };
}

// The person's override: printable ASCII, 20..300 chars ("" = automatic).
const validUserAgent = s => typeof s === "string" && (s === "" || (s.length >= 20 && s.length <= 300 && /^[\x20-\x7e]+$/.test(s)));
module.exports = { buildUserAgent, clientHints, validUserAgent };
