const { app, BrowserWindow, session } = require("electron");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("proxy-server", "http://127.0.0.1:1");
app.setPath("userData", process.env.BENCH_PROFILE);
app.whenReady().then(() => {
  if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(process.env.BENCH_URL)) return app.exit(2);
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !d.url.startsWith(new URL(process.env.BENCH_URL).origin + "/") && !d.url.startsWith("data:") }));
  const win = new BrowserWindow({ width: 900, height: 640, webPreferences: { sandbox: true, backgroundThrottling: false } });
  win.loadURL(process.env.BENCH_URL).catch(() => app.exit(1));
});
