// Takes the README screenshots (docs/screenshots/*.png).
//
// Loads the built renderer (out/renderer) in an Electron window of the same size as the app
// window, with a mocked `window.zapret` (the ZapretApi contract from src/shared/contracts.ts)
// instead of the real IPC bridge. Neither the main process, winws2 nor Windows is needed;
// nothing here touches the network or the engine. All data shown is made up for the picture.
//
// Run with `npm run screenshots` (builds first). Needs a display (macOS/Windows; xvfb on Linux).
// Options (environment variables):
//   SCREENSHOT_SCALE  pixel density of the images, default 2 (sharp text; ~110 KB per image)
//   SCREENSHOT_OUT    output directory, default docs/screenshots
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WIDTH = 1040; // same as createWindow() in src/main/index.ts
const HEIGHT = 700;
const scale = Number(process.env.SCREENSHOT_SCALE) || 2;
const outDir = path.resolve(process.env.SCREENSHOT_OUT || path.join(__dirname, '../docs/screenshots'));
const renderer = path.join(__dirname, '../out/renderer/index.html');

app.commandLine.appendSwitch('force-device-scale-factor', String(scale));

// ---- Mock data (illustrative only) ---------------------------------------------------------

const SERVICE_IDS = {
  Discord: 'discord',
  'Discord Gateway': 'discord',
  YouTube: 'youtube',
  'YouTube Video Redirect': 'youtube',
  Twitch: 'svc-sample0001',
};
const ok = (service, target, protocol, latencyMs) => ({
  serviceId: SERVICE_IDS[service] || 'control',
  service,
  decisive: service === 'Discord' || service === 'YouTube' || service === 'Twitch',
  target,
  protocol,
  ok: true,
  latencyMs,
  detail: '',
});
const probes = [
  ok('Discord', 'discord.com', 'HTTP/1.1', 212),
  ok('Discord', 'discord.com', 'TLS 1.2', 187),
  ok('Discord', 'discord.com', 'TLS 1.3', 176),
  ok('Discord Gateway', 'gateway.discord.gg', 'TLS 1.3', 164),
  ok('YouTube', 'www.youtube.com', 'HTTP/1.1', 238),
  ok('YouTube', 'www.youtube.com', 'TLS 1.2', 201),
  ok('YouTube', 'www.youtube.com', 'TLS 1.3', 195),
  ok('YouTube Video Redirect', 'redirector.googlevideo.com', 'TLS 1.3', 173),
  ok('Twitch', 'www.twitch.tv', 'HTTP/1.1', 143),
  ok('Контроль Cloudflare', 'www.cloudflare.com', 'TLS 1.3', 58),
];
const failedProbes = probes.map((probe) => ({
  ...probe,
  ok: false,
  latencyMs: null,
  detail: 'Неопределённо: истекло время ожидания.',
}));
// Sample settings: one custom service and a few exclusions (shown on the status and services screens).
const settings = {
  builtin: { discord: true, youtube: true },
  services: [
    {
      id: 'svc-sample0001',
      name: 'Twitch',
      domains: ['twitch.tv', 'ttvnw.net', 'jtvnw.net'],
      url: 'https://www.twitch.tv/',
      enabled: true,
    },
  ],
  exclusions: ['sberbank.ru', 'gosuslugi.ru', 'nalog.gov.ru'],
  checkUpdates: true,
  autoSearch: 'fast',
};
// A made-up newer release for the update banner picture.
const release = {
  status: 'available',
  version: '0.3.0',
  url: 'https://github.com/CleanTopic/F__K-Blocks/releases/tag/v0.3.0',
  notes: 'Проверка обновлений при запуске, исправления подбора стратегий.',
};
const report = {
  installation: {},
  checks: [],
  status: 'ready',
  luaInitArgs: [],
  checkedAt: '2026-01-01T00:00:00.000Z',
};
const base = {
  phase: 'off',
  enabled: false,
  detail: 'Нажмите кнопку, чтобы запустить проверку.',
  strategy: null,
  progress: null,
  report,
  results: [],
  generatedStrategy: null,
};
// Made-up result of the automatic search, shown on the services screen and in the "found" state.
const found = {
  id: 'auto-1cf8dd97',
  name: 'fake + multisplit, автоTTL −2',
  args: [
    '--lua-desync=fake:blob=fake_default_tls:ip_autottl=-2,3-20:ip6_autottl=-2,3-20:repeats=1',
    '--lua-desync=multisplit:pos=midsld',
  ],
  createdAt: '2026-12-18T10:00:00.000Z',
  zapretVersion: 'v1.0.4',
};

/**
 * One entry per picture, in README order. `open` expands "Подробнее о проверке"; `fit` makes the
 * window as tall as the page, so the expanded details are not cut off (the window is resizable).
 * `view: 'services'` opens the "Сервисы и исключения" screen via the sidebar; `edit` then opens the
 * edit form of the sample service.
 */
const shots = [
  { file: 'off.png', state: base },
  {
    file: 'testing.png',
    state: {
      ...base,
      phase: 'testing',
      detail: 'Проверяем стратегию 2 из 3.',
      strategy: 'TLS fake + multisplit',
      progress: { current: 2, total: 3 },
      results: [], // the orchestrator clears the results when it starts the next strategy
    },
  },
  {
    file: 'auto.png',
    state: {
      ...base,
      phase: 'generating',
      detail: 'Готовые стратегии не подошли. Автоподбор: вариант 14 из 46.',
      strategy: 'fake, TTL 4',
      progress: { current: 14, total: 46 },
      results: [],
    },
  },
  {
    file: 'on.png',
    open: true,
    fit: true,
    state: {
      ...base,
      phase: 'on',
      enabled: true,
      detail: 'Discord и YouTube доступны.',
      strategy: 'TLS fake + multisplit',
      results: probes,
    },
  },
  {
    file: 'error.png',
    state: {
      ...base,
      phase: 'error',
      detail: 'Доступность сервисов (Discord, YouTube) не подтверждена ни одной стратегией.',
      results: failedProbes,
    },
  },
  {
    file: 'services.png',
    view: 'services',
    fit: true,
    state: {
      ...base,
      phase: 'on',
      enabled: true,
      strategy: found.name,
      results: probes,
      generatedStrategy: found,
    },
  },
  {
    file: 'update.png',
    update: true,
    state: {
      ...base,
      phase: 'on',
      enabled: true,
      detail: 'Discord и YouTube доступны.',
      strategy: 'TLS fake + multisplit',
      results: probes,
    },
  },
  {
    file: 'services-edit.png',
    view: 'services',
    edit: 'Twitch',
    fit: true,
    state: { ...base, phase: 'on', enabled: true, strategy: 'TLS fake + multisplit', results: probes },
  },
];

// ---- Mock preload --------------------------------------------------------------------------
// Written to a temporary directory at run time so the script stays one self-contained file.

const preloadSource = `
const { contextBridge } = require('electron');
const base = ${JSON.stringify(base)};
let state = base;
let update = { status: 'none' };
const updateListeners = new Set();
const settings = ${JSON.stringify(settings)};
const listeners = new Set();
contextBridge.exposeInMainWorld('zapret', {
  inspect: async () => base.report,
  getState: async () => state,
  setEnabled: async () => state,
  restartSelection: async () => state,
  resetGeneratedStrategy: async () => state,
  getSettings: async () => settings,
  updateSettings: async (next) => ({ ok: true, settings: next }),
  onState: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
  getUpdateState: async () => update,
  checkForUpdates: async () => update,
  openReleasePage: async () => false,
  openDonate: async () => false,
  dismissUpdate: async () => update,
  onUpdateState: (listener) => { updateListeners.add(listener); return () => updateListeners.delete(listener); },
  minimize: async () => {},
  toggleMaximize: async () => false,
  close: async () => {},
});
contextBridge.exposeInMainWorld('screenshotMock', {
  emit: (next) => { state = next; listeners.forEach((listener) => listener(state)); },
  emitUpdate: (next) => { update = next; updateListeners.forEach((listener) => listener(update)); },
});
`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (!fs.existsSync(renderer)) throw new Error(`Нет ${renderer}: сначала выполните npm run build.`);
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fk-screenshots-'));
  const preload = path.join(tmp, 'preload.cjs');
  fs.writeFileSync(preload, preloadSource);

  const errors = [];
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    useContentSize: true,
    show: false,
    frame: false,
    backgroundColor: '#0b0b0c',
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message);
  });
  await win.loadFile(renderer);
  await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');

  for (const shot of shots) {
    await win.webContents.executeJavaScript(`window.screenshotMock.emit(${JSON.stringify(shot.state)})`);
    await win.webContents.executeJavaScript(
      `window.screenshotMock.emitUpdate(${JSON.stringify(shot.update ? release : { status: 'none' })})`,
    );
    await win.webContents.executeJavaScript(`(async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const click = (selector, text) =>
        [...document.querySelectorAll(selector)].find((el) => el.innerText.trim() === text)?.click();
      click('.nav-item', ${JSON.stringify(shot.view === 'services' ? 'Сервисы и исключения' : 'Состояние')});
      await sleep(400);
      const details = document.querySelector('.details');
      if (details) details.open = ${shot.open ? 'true' : 'false'};
      ${shot.edit ? `document.querySelector('[aria-label="Изменить сервис ${shot.edit}"]').click();` : ''}
    })()`);
    await sleep(300);
    const pageHeight = shot.fit
      ? await win.webContents.executeJavaScript('document.documentElement.scrollHeight')
      : HEIGHT;
    win.setContentSize(WIDTH, Math.max(HEIGHT, pageHeight));
    await sleep(1800); // let the enter animations and the progress bar settle
    let image = await win.webContents.capturePage();
    // capturePage uses the display's pixel density; normalise to the requested scale.
    const wanted = { width: WIDTH * scale, height: Math.max(HEIGHT, pageHeight) * scale };
    if (image.getSize().width !== wanted.width) image = image.resize({ ...wanted, quality: 'best' });
    const size = image.getSize();
    const png = image.toPNG();
    fs.writeFileSync(path.join(outDir, shot.file), png);
    console.log(`${shot.file}: ${size.width}x${size.height}, ${(png.length / 1024).toFixed(0)} KB`);
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  if (errors.length) throw new Error(`Ошибки консоли renderer:\n${errors.join('\n')}`);
}

app
  .whenReady()
  .then(main)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
