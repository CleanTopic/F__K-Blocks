// Isolated network smoke test. Never log signed playback URLs, headers or cookies.
const { app, BrowserWindow, session } = require('electron');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const [profile, page] = process.argv.slice(2);
if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36}$/.test(page)) throw Error('Invalid test page');
const pacScript = readFileSync(path.join(profile, 'test.pac-url'), 'utf8');
if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}\.pac$/.test(pacScript)) throw Error('Invalid PAC URL');
app.setPath('userData', profile);
// Diagnostic mode: FKB_GV_IP maps every *.googlevideo.com host to one reachable Google edge IP and uses
// SOCKS4 (local DNS) so the mapping applies. Used to test whether node-specific cache IPs are the problem.
const gvIp = process.env.FKB_GV_IP;
if (gvIp) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(gvIp)) throw Error('Invalid FKB_GV_IP');
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP *.googlevideo.com ' + gvIp);
}
if (process.env.FKB_NETLOG) app.commandLine.appendSwitch('log-net-log', process.env.FKB_NETLOG); // local debugging only; contains URLs
app.commandLine.appendSwitch('disable-background-networking');
app.dock.hide();
let win;
async function run() {
  await app.whenReady();
  const ses = session.fromPartition('playback', { cache: false });
  const port = process.env.FKB_PROXY_PORT || '19876';
  if (gvIp) {
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: 'socks4://127.0.0.1:' + port });
  } else {
    await ses.setProxy({ mode: 'pac_script', pacScript });
    await ses.forceReloadProxyConfig();
    const route = await ses.resolveProxy('https://www.youtube.com/');
    if (!route.startsWith('SOCKS5 127.0.0.1:' + port))
      throw Error('Unexpected proxy: ' + (route === 'DIRECT' ? 'DIRECT' : 'other'));
  }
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
    // Host names only (never paths, queries or headers), to find which media servers fail.
    const hostKey = new URL(d.url).hostname + ' ' + kind;
    if (!counters.has(hostKey)) console.log('Media host', hostKey);
    counters.set(hostKey, (counters.get(hostKey) || 0) + 1);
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
run().catch((error) => {
  console.error(
    'Chromium test setup failed',
    error.message.startsWith('Unexpected proxy:') ? error.message : error.code,
  );
  app.exit(1);
});
