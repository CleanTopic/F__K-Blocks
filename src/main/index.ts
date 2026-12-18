import { app, BrowserWindow, ipcMain, session, type IpcMainInvokeEvent } from 'electron';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDiagnostics } from '../diagnostics/index';
import { probeServices } from '../diagnostics/probes';
import { inspectBundledInstallation } from '../engine/index';
import { buildStrategies } from '../engine/strategies';
import type { InspectionReport, ZapretState } from '../shared/contracts';
import { createEngineProcess, type EngineProcess } from './engine-process';
import { ZapretOrchestrator } from './orchestrator';

/** IPC channel names; must stay in sync with src/preload/index.ts. */
const Channel = {
  inspect: 'zapret:inspect',
  getState: 'zapret:get-state',
  setEnabled: 'zapret:set-enabled',
  state: 'zapret:state',
  minimize: 'zapret:window-minimize',
  toggleMaximize: 'zapret:window-toggle-maximize',
  close: 'zapret:window-close',
} as const;

const here = path.dirname(fileURLToPath(import.meta.url));
// electron-vite emits out/main/index.js, out/preload/index.cjs and out/renderer/index.html.
const preloadPath = path.join(here, '../preload/index.cjs');
const rendererIndex = path.join(here, '../renderer/index.html');
const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];

/** Bundled engine resources: next to the executable when packaged, in the repository during development. */
const resourcesDirectory = (): string => (app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'));
const iconPath = (): string => path.join(resourcesDirectory(), 'icon.ico');

type Preferences = { enabled: boolean; lastStrategy: string | null };
const preferencesFile = (): string => path.join(app.getPath('userData'), 'preferences.json');

async function readPreferences(): Promise<Preferences> {
  try {
    const raw: unknown = JSON.parse(await readFile(preferencesFile(), 'utf8'));
    const value = (raw ?? {}) as Partial<Preferences>;
    return {
      enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
      lastStrategy: typeof value.lastStrategy === 'string' ? value.lastStrategy : null,
    };
  } catch {
    return { enabled: true, lastStrategy: null };
  }
}

async function writePreferences(value: Preferences): Promise<void> {
  const file = preferencesFile();
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify(value), 'utf8');
  await rename(temporary, file);
}

let mainWindow: BrowserWindow | null = null;
let orchestrator: ZapretOrchestrator | null = null;
let engine: EngineProcess | null = null;
let shutdown: Promise<void> | null = null;

function broadcast(state: ZapretState): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(Channel.state, state);
  }
}

/** Accept IPC only from the app's own main window and its main frame. */
function trusted(event: IpcMainInvokeEvent): boolean {
  return mainWindow !== null && !mainWindow.isDestroyed()
    && event.sender === mainWindow.webContents && event.senderFrame === mainWindow.webContents.mainFrame;
}

function handle<T>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('Недоверенный источник запроса.');
    return fn(event, ...args);
  });
}

function createOrchestrator(): ZapretOrchestrator {
  engine = createEngineProcessLazy();
  return new ZapretOrchestrator({
    inspect: inspectBundled,
    strategies: report => (report.installation.root ? buildStrategies(report.installation.root, report.luaInitArgs) : []),
    probe: signal => probeServices(signal),
    engine,
    readPreferences,
    writePreferences,
    onState: broadcast,
  });
}

async function inspectBundled(): Promise<InspectionReport> {
  return runDiagnostics(await inspectBundledInstallation(resourcesDirectory()));
}

/**
 * The engine factory needs the bundled root and Lua init arguments, which come from the
 * (async) installation inspection. The proxy resolves them on first start and delegates.
 */
function createEngineProcessLazy(): EngineProcess {
  let inner: EngineProcess | null = null;
  let disposed = false;
  const exits = new Set<(code: number | null) => void>();
  const logListeners = new Set<(line: string) => void>();
  const unsubscribers: Array<() => void> = [];
  return {
    async start(id, signal) {
      if (disposed) throw new Error('Управление движком уже завершено.');
      if (!inner) {
        const report = await inspectBundled();
        if (!report.installation.root || report.luaInitArgs.length < 2) throw new Error('Встроенный комплект не прошёл локальную проверку.');
        inner = createEngineProcess(report.installation.root, report.luaInitArgs);
        for (const listener of exits) unsubscribers.push(inner.onExit(listener));
        for (const listener of logListeners) unsubscribers.push(inner.onLog(listener));
      }
      await inner.start(id, signal);
    },
    async stop() { await inner?.stop(); },
    async dispose() {
      disposed = true;
      await inner?.dispose();
      for (const off of unsubscribers) off();
      exits.clear();
      logListeners.clear();
    },
    isRunning() { return inner?.isRunning() ?? false; },
    onExit(listener) {
      exits.add(listener);
      if (inner) unsubscribers.push(inner.onExit(listener));
      return () => { exits.delete(listener); };
    },
    getLog() { return inner?.getLog() ?? []; },
    onLog(listener) {
      logListeners.add(listener);
      if (inner) unsubscribers.push(inner.onLog(listener));
      return () => { logListeners.delete(listener); };
    },
  };
}

function registerIpc(): void {
  handle(Channel.inspect, () => inspectBundled());
  handle(Channel.getState, () => orchestrator!.getState());
  handle(Channel.setEnabled, (_event, enabled) => {
    if (typeof enabled !== 'boolean') throw new TypeError('Некорректное значение параметра enabled.');
    return orchestrator!.setEnabled(enabled);
  });
  handle(Channel.minimize, () => { mainWindow?.minimize(); });
  handle(Channel.toggleMaximize, () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  handle(Channel.close, () => { mainWindow?.close(); });
}

function isAppUrl(url: string): boolean {
  if (devServerUrl) return url.startsWith(devServerUrl);
  return url.startsWith('file://');
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1040,
    height: 700,
    minWidth: 820,
    minHeight: 560,
    show: false,
    frame: false, // the renderer draws its own window controls
    backgroundColor: '#0b0b0c',
    title: 'F__K Blocks',
    icon: iconPath(),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  window.once('ready-to-show', () => window.show());
  // The app is a single local page: no new windows, no navigation away from it.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!isAppUrl(url)) event.preventDefault(); });
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  if (devServerUrl) void window.loadURL(devServerUrl);
  else void window.loadFile(rendererIndex);
  return window;
}

function hardenSession(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  if (!devServerUrl) {
    // Defence in depth on top of the CSP meta tag in index.html.
    ses.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"],
        },
      });
    });
  }
}

/** Stops the engine exactly once; safe to call from several quit paths. */
function shutdownOnce(): Promise<void> {
  shutdown ??= (async () => {
    try { await orchestrator?.close(); }
    catch { /* fall through to the hard dispose below */ }
    try { await engine?.dispose(); }
    catch { /* nothing more can be done at exit */ }
  })();
  return shutdown;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', event => event.preventDefault());
  });

  app.on('before-quit', event => {
    if (shutdown) return;
    // Finish stopping the engine before the process exits.
    event.preventDefault();
    void shutdownOnce().finally(() => app.quit());
  });
  app.on('window-all-closed', () => { app.quit(); });
  app.on('will-quit', () => { ipcMain.removeAllListeners(); });

  void app.whenReady().then(() => {
    hardenSession();
    orchestrator = createOrchestrator();
    registerIpc();
    mainWindow = createWindow();
    void orchestrator.initialize().catch(() => undefined);
  });
}
