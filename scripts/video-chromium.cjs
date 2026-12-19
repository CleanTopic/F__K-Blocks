// Isolated network smoke test. Never log signed playback URLs, headers or cookies.
const { app, BrowserWindow, session } = require('electron');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const [profile, page] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36}$/.test(page)) throw Error('Invalid test page');
const pacScript = readFileSync(path.join(profile, 'test.pac-url'), 'utf8');
if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}\.pac$/.test(pacScript)) throw Error('Invalid PAC URL');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.dock.hide();
let win;
async function run() {
  await app.whenReady();
  const ses = session.fromPartition('playback', { cache: false });
  await ses.setProxy({ mode: 'pac_script', pacScript });
  const route = await ses.resolveProxy('https://www.youtube.com/');
  if (!route.startsWith('SOCKS5 127.0.0.1:19876')) throw Error('Unexpected proxy');
  ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());
  const filter = { urls: ['https://*.googlevideo.com/*'] };
  const counters = new Map();
  function record(d, kind) {
    if (!new URL(d.url).pathname.includes('videoplayback')) return;
    const count = (counters.get(kind) || 0) + 1;
    counters.set(kind, count);
    if (count === 1 || count % 5 === 0) console.log('Googlevideo', kind, count);
  }
  ses.webRequest.onBeforeRequest(filter, (d, cb) => {
    record(d, 'request');
    cb({});
  });
  ses.webRequest.onResponseStarted(filter, (d) => record(d, 'HTTP ' + d.statusCode));
  ses.webRequest.onErrorOccurred(filter, (d) => record(d, d.error));
  win = new BrowserWindow({
    show: false,
    webPreferences: {
      session: ses,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  await win.loadURL(page);
}
setTimeout(() => app.exit(1), 100000);
run().catch(() => {
  console.error('Chromium test setup failed');
  app.exit(1);
});
