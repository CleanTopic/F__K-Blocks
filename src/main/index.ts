import { macCiscoStatus, macCiscoClient } from './mac-cisco';
import { routeCheck } from './route-check';
import { ciscoStatus, ciscoAction, findCiscoClient } from './cisco';
import { isChatGptPackage, MAX_VPN_IMPORT_BYTES } from '../shared/vpn';
import { DomainMemory } from './domain-memory';
import { DomainSearch } from './domain-search';
import { openDonate } from './donate';
import { watchNetwork } from './network-watch';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  powerMonitor,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDiagnostics } from '../diagnostics/index';
import { probeServices } from '../diagnostics/probes';
import { inspectBundledInstallation } from '../engine/index';
import { writeHostlists, type HostlistFiles } from '../engine/hostlists';
import { generateCandidates } from '../engine/blockcheck';
import { buildStrategies } from '../engine/strategies';
import type {
  InspectionReport,
  SettingsUpdateResult,
  UpdateState,
  UserSettings,
  ZapretState,
} from '../shared/contracts';
import { buildServicePlan, type ServicePlan } from '../shared/service-plan';
import { validateSettings } from '../shared/settings';
import { isReleaseUrl } from '../shared/updates';
import { inspectMac, macStrategies } from '../engine/macos';
import { probeMac } from './mac-session';
import { BrowserProxy } from './browser-proxy';
import { YOUTUBE_DOMAINS } from './youtube-pac';
import { createEngineProcess, createMacEngineProcess, type EngineProcess } from './engine-process';
import { ZapretOrchestrator } from './orchestrator';
import { AppLog, logHeader } from './app-log';
import { createLazyEngine } from './lazy-engine';
import { createShutdown } from './shutdown';
import { isAppUrl } from './navigation';
import { PreferencesStore } from './preferences-store';
import { fetchGitHub, prepareUpdate } from './windows-update';
import { UpdateChecker } from './updates';
import { isProcessElevated } from './elevation';
import { createAwgBackend, createSingBoxBackend, runCommand, SINGBOX_EXECUTABLE } from './vpn-backends';
import { macKillSwitchEmergencyRelease, macKillSwitchLock } from './mac-kill-switch';
import { createMacTunEngine, osascriptElevated } from './vpn-mac-engine';
import { installedAppCatalog, scanInstalledApps } from './installed-apps';
import { VpnFirewall } from './vpn-firewall';
import { powerShellExe, system32 } from './windows-paths';
import { powerShellArgs, VpnKillSwitch, type ScriptRunner } from './vpn-killswitch';
import { sandboxPrograms, VpnManager } from './vpn-manager';
import { createVpnEngineProcess } from './vpn-process';
import { verifyPinnedFiles, IntegrityError } from './integrity';
import { VPN_HASHES } from './integrity.generated';
import { VpnProfileStore } from './vpn-store';
import type { VpnAppList, VpnRoutingMode, VpnState } from '../shared/contracts';
import { normalizeAppPath } from '../shared/vpn';
import { e2eBuild, e2eRequested, e2eVpnTiming } from './e2e-gate';
import { WINDOW_READY_TIMEOUT_MS, whenWindowReady } from './window-ready';

/** IPC channel names; must stay in sync with src/preload/index.ts. */
const Channel = {
  inspect: 'zapret:inspect',
  getState: 'zapret:get-state',
  setEnabled: 'zapret:set-enabled',
  restart: 'zapret:restart',
  resetGenerated: 'zapret:reset-generated-strategy',
  copyLog: 'zapret:copy-log',
  getSettings: 'zapret:get-settings',
  updateSettings: 'zapret:update-settings',
  state: 'zapret:state',
  waitForStartup: 'zapret:wait-for-startup',
  getUpdateState: 'zapret:get-update-state',
  installUpdate: 'zapret:install-update',
  checkForUpdates: 'zapret:check-for-updates',
  openReleasePage: 'zapret:open-release-page',
  openDonate: 'zapret:open-donate',
  dismissUpdate: 'zapret:dismiss-update',
  updateState: 'zapret:update-state',
  setBrowserProxy: 'zapret:set-browser-proxy',
  minimize: 'zapret:window-minimize',
  toggleMaximize: 'zapret:window-toggle-maximize',
  close: 'zapret:window-close',
} as const;

const VpnChannel = {
  ciscoIsolation: 'vpn:cisco-isolation',
  routeCheck: 'vpn:route-check',
  ciscoStatus: 'vpn:cisco-status',
  ciscoAction: 'vpn:cisco-action',
  applyRoutes: 'vpn:apply-routes',
  openCisco: 'vpn:open-cisco',
  refreshSubscription: 'vpn:refresh-subscription',
  getState: 'vpn:get-state',
  setExperimental: 'vpn:set-experimental',
  importProfile: 'vpn:import-profile',
  importProfileFile: 'vpn:import-profile-file',
  removeProfile: 'vpn:remove-profile',
  selectProfile: 'vpn:select-profile',
  listInstalledApps: 'vpn:list-installed-apps',
  installedAppIcon: 'vpn:installed-app-icon',
  applySandbox: 'vpn:apply-sandbox',
  selectInstalledApp: 'vpn:select-installed-app',
  addApp: 'vpn:add-app',
  removeApp: 'vpn:remove-app',
  setBlockWithFirewall: 'vpn:set-block-with-firewall',
  setRoutingMode: 'vpn:set-routing-mode',
  setKillSwitch: 'vpn:set-kill-switch',
  setStrictDns: 'vpn:set-strict-dns',
  connect: 'vpn:connect',
  disconnect: 'vpn:disconnect',
  state: 'vpn:state',
} as const;

const here = path.dirname(fileURLToPath(import.meta.url));
// electron-vite emits out/main/index.js, out/preload/index.cjs and out/renderer/index.html.
const preloadPath = path.join(here, '../preload/index.cjs');
const rendererIndex = path.join(here, '../renderer/index.html');
const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'];

/** Bundled engine resources: next to the executable when packaged, in the repository during development. */
const resourcesDirectory = (): string =>
  app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
const iconPath = (): string => path.join(resourcesDirectory(), 'icon.ico');

const preferencesFile = (): string => path.join(app.getPath('userData'), 'preferences.json');
/** Generated hostlists live in userData, never in the (possibly read-only) install directory. */
const hostlistsDirectory = (): string => path.join(app.getPath('userData'), 'hostlists');

let store: PreferencesStore | null = null;
let vpn: VpnManager | null = null;
const vpnDirectory = (): string => path.join(app.getPath('userData'), 'vpn');
/** Engines of the experimental VPN (resources/vpn/<engine>), fetched by scripts/fetch-engines, never committed. */
const vpnEngineRoot = (name: string): string => path.join(resourcesDirectory(), 'vpn', name);

/** Hostlists of the current run; written by loadPlan() right before the engine is started. */
let activeHostlists: HostlistFiles | null = null;
const catalog = installedAppCatalog(scanInstalledApps, (error) =>
  appLog?.write(`[программы] не удалось обновить список: ${error instanceof Error ? error.message : 'ошибка'}`),
);
const currentHostlists = (): HostlistFiles => {
  if (!activeHostlists) throw new Error('Списки доменов для движка не подготовлены.');
  return activeHostlists;
};

async function loadPlan(): Promise<ServicePlan> {
  const { settings, vpn } = await store!.read();
  const plan = buildServicePlan(settings);
  const excluded = [...vpn.bypassApps, ...(vpn.ciscoApps ?? [])];
  if (process.platform === 'win32' && !plan.zapretApps && excluded.length) {
    plan.zapretExcludedApps = sandboxPrograms([...excluded, path.join(vpnEngineRoot('sing-box'), 'sing-box.exe')]);
    appLog?.write(
      `[zapret] исключены из обработки (маршруты Sandbox «мимо VPN»/Cisco): ${plan.zapretExcludedApps.map((file) => path.win32.basename(file)).join(', ')}`,
    );
  }
  if (plan.zapretApps) {
    if (process.platform !== 'win32') throw new Error('Выбор приложений zapret доступен только в Windows.');
    plan.zapretApps = sandboxPrograms(plan.zapretApps);
  }
  if (process.platform === 'darwin') {
    plan.tlsDomains = [...new Set([...plan.tlsDomains, ...YOUTUBE_DOMAINS])];
    activeExclusions = plan.excludeDomains;
    activePacDomains = plan.tlsDomains;
  }
  activeHostlists = await writeHostlists(hostlistsDirectory(), plan);
  return plan;
}

async function updateSettings(input: unknown): Promise<SettingsUpdateResult> {
  // The renderer is not trusted: everything is re-validated and normalised here.
  const { settings, issues } = validateSettings(input);
  if (issues.length) return { ok: false, issues };
  const { settings: previous, vpn } = await store!.read();
  const reserved = new Set(
    [...(vpn.ciscoApps ?? []), ...vpn.bypassApps, ...vpn.selectedApps, ...vpn.blockedApps].map((p) => p.toLowerCase()),
  );
  if (settings.zapretApps?.some((file) => reserved.has(file.toLowerCase()) && !previous.zapretApps?.includes(file)))
    return {
      ok: false,
      issues: [{ path: 'zapretApps', message: 'Измените назначенный маршрут программы в Sandbox.' }],
    };
  if (settings.zapretApps?.some((file) => !previous.zapretApps?.includes(file) && !catalog.accepts(file)))
    return { ok: false, issues: [{ path: 'zapretApps', message: 'Обновите список приложений и повторите выбор.' }] };
  await store!.update({ settings });
  // Changing the GitHub sign-in changes what the update check may see, so ask again right away.
  if (previous.useGitHubLogin !== settings.useGitHubLogin) void updates?.checkNow().catch(() => undefined);
  return { ok: true, settings };
}

let updates: UpdateChecker | null = null;
let startup: Promise<void>;
let updateTimer: NodeJS.Timeout | null = null;

/** Sends to the renderer only while the window and its web contents still exist (they can be gone during quit). */
function sendToWindow(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed())
    mainWindow.webContents.send(channel, payload);
}

function broadcastUpdate(state: UpdateState): void {
  sendToWindow(Channel.updateState, state);
}

let installingUpdate = false;
async function installUpdate(): Promise<boolean> {
  const state = updates?.getState();
  if (process.platform !== 'win32' || !app.isPackaged || installingUpdate || shutdown || state?.status !== 'available')
    return false;
  installingUpdate = true;
  try {
    const execPath = await prepareUpdate(
      process.execPath,
      state.version,
      app.getVersion(),
      !!(await store!.read()).settings.useGitHubLogin,
    );
    if (shutdown) return false;
    app.relaunch({ execPath, args: [] });
    app.quit();
    return true;
  } catch (error) {
    appLog?.write('[updates] installation failed: ' + (error instanceof Error ? error.name : 'error'));
    installingUpdate = false;
    return false;
  }
}

function createUpdateChecker(): UpdateChecker {
  return new UpdateChecker({
    currentVersion: app.getVersion(),
    fetch: async (url, init) => fetchGitHub(url, init, !!(await store!.read()).settings.useGitHubLogin),
    read: async () => ({ updates: (await store!.read()).updates }),
    write: async (stored) => {
      await store!.update({ updates: stored });
    },
    now: () => Date.now(),
    // Defence in depth: the checker already refuses anything but a releases page of this project.
    openExternal: async (url) => {
      if (!isReleaseUrl(url)) throw new Error('Недопустимый адрес страницы релиза.');
      await shell.openExternal(url);
    },
    log: (message) => appLog?.write(message),
    onState: broadcastUpdate,
  });
}

/** The application journal (userData/app.log); the orchestrator and the engine write into it. */
let appLog: AppLog | null = null;
let browsers: BrowserProxy | undefined;
let activeExclusions: readonly string[] = [];
/** Domains the macOS PAC sends to tpws: every bypassed service, not only YouTube. */
let activePacDomains: readonly string[] = [];
let mainWindow: BrowserWindow | null = null;
let orchestrator: ZapretOrchestrator | null = null;
let domainMemory: DomainMemory | undefined;
let engine: EngineProcess | null = null;
let shutdown: ReturnType<typeof createShutdown> | null = null;

function withBrowserState(state: ZapretState) {
  return browsers ? { ...state, browserProxy: browsers.state } : state;
}
function broadcast(state: ZapretState): void {
  if (state.phase !== 'on') void browsers?.stop();
  sendToWindow(Channel.state, withBrowserState(state));
}

/** Accept IPC only from the app's own main window and its main frame. */
function trusted(event: IpcMainInvokeEvent): boolean {
  return (
    mainWindow !== null &&
    !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame
  );
}

function handle<T>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('Недоверенный источник запроса.');
    return fn(event, ...args);
  });
}

function createOrchestrator(): ZapretOrchestrator {
  const mac = process.platform === 'darwin';
  const domainSearch = domainMemory && new DomainSearch(domainMemory);
  appLog = new AppLog(path.join(app.getPath('userData'), 'app.log'));
  void appLog.rotate().then(() => appLog?.write(`Запуск приложения ${app.getVersion()}`));
  if (mac) {
    const helper = app.isPackaged
      ? path.join(process.resourcesPath, 'macos', 'browser-proxy')
      : path.join(app.getAppPath(), 'out', 'macos', 'browser-proxy');
    browsers = new BrowserProxy(helper, app.getPath('userData'), () => {
      if (orchestrator) sendToWindow(Channel.state, withBrowserState(orchestrator.getState()));
    });
  }
  engine = mac
    ? createMacEngineProcess(
        path.join(resourcesDirectory(), 'macos'),
        currentHostlists,
        undefined,
        path.join(app.getPath('userData'), 'tpws.pid'),
      )
    : createEngineProcessLazy(domainSearch);
  return new ZapretOrchestrator({
    domainSearch,
    inspect: inspectBundled,
    loadPlan,
    strategies: mac
      ? macStrategies
      : (report) =>
          report.installation.root
            ? buildStrategies(report.installation.root, report.luaInitArgs, currentHostlists())
            : [],
    probe: mac ? probeMac : probeServices,
    engine,
    autoCandidates: mac ? undefined : (protocol, mode) => generateCandidates({ protocol, mode }),
    readPreferences: async () => {
      const { enabled, lastStrategy, generatedStrategy } = await store!.read();
      return { enabled, lastStrategy, generatedStrategy: mac ? null : generatedStrategy };
    },
    writePreferences: async ({ enabled, lastStrategy, generatedStrategy }) => {
      await store!.update(
        mac ? { enabled, lastStrategy } : { enabled, lastStrategy, generatedStrategy: generatedStrategy ?? null },
      );
    },
    onState: broadcast,
    log: (message) => appLog?.write(message),
  });
}

async function inspectBundled(): Promise<InspectionReport> {
  if (process.platform === 'darwin') return inspectMac(resourcesDirectory());
  return runDiagnostics(await inspectBundledInstallation(resourcesDirectory()));
}

/** The real engine needs the bundled root and Lua init arguments from the (async) installation inspection. */
function createEngineProcessLazy(domainSearch?: DomainSearch): EngineProcess {
  return createLazyEngine(async () => {
    const report = await inspectBundled();
    if (!report.installation.root || report.luaInitArgs.length < 2)
      throw new Error('Встроенный комплект не прошёл локальную проверку.');
    return createEngineProcess(
      report.installation.root,
      report.luaInitArgs,
      currentHostlists,
      path.join(app.getPath('userData'), 'winws2.pid'),
      domainSearch,
    );
  });
}

function createVpnManager(): VpnManager {
  const windows = process.platform === 'win32';
  const mac = process.platform === 'darwin';
  const runDirectory = path.join(vpnDirectory(), 'run');
  const system32Dir = system32();
  const elevated = () => isProcessElevated();
  const engineFor = (name: string) => {
    const unprivileged = createVpnEngineProcess(vpnEngineRoot(name), {
      pidFile: path.join(runDirectory, `${name}.pid`),
      ensureElevated: elevated,
      verify: (directory, executable) => {
        const pins = VPN_HASHES[name];
        if (!pins) return Promise.reject(new IntegrityError(executable, 'unpinned'));
        return verifyPinnedFiles(directory, pins, [executable]);
      },
    });
    // macOS: a TUN device needs root. The engine is started through the system password dialog by a supervisor that
    // stops it again on disconnect or when the app disappears; only `sing-box check` runs unprivileged.
    if (!mac || name !== 'sing-box') return unprivileged;
    return createMacTunEngine({
      engineRoot: vpnEngineRoot(name),
      runDirectory,
      sha256: () => VPN_HASHES[name]?.[SINGBOX_EXECUTABLE],
      checker: unprivileged,
    });
  };
  const journalFile = path.join(vpnDirectory(), 'firewall-journal.json');
  const firewall = new VpnFirewall(
    (args) =>
      runCommand(path.join(system32Dir, 'netsh.exe'), args, 15_000).then(({ code }) => {
        if (code !== 0) throw new Error('netsh завершился с ошибкой');
      }),
    {
      load: async () => {
        try {
          const parsed = JSON.parse(await readFile(journalFile, 'utf8')) as unknown;
          return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === 'string' && normalizeAppPath(item).ok)
            : [];
        } catch {
          return [];
        }
      },
      save: async (paths) => {
        await mkdir(path.dirname(journalFile), { recursive: true });
        await writeFile(journalFile, JSON.stringify(paths), 'utf8');
      },
    },
  );
  const powershell = powerShellExe();
  const runFirewall: ScriptRunner = (script, data) =>
    runCommand(
      powershell,
      powerShellArgs('$env:PSModulePath = "$PSHOME\\Modules"\n' + script),
      120_000,
      data ? { FKB_KILLSWITCH: JSON.stringify(data) } : undefined,
    );
  return new VpnManager({
    timing: e2eVpnTiming(),
    ciscoStatus: mac ? macCiscoStatus : ciscoStatus,
    ciscoGuard: windows ? new VpnKillSwitch(runFirewall, 'FKB-Cisco-Only') : undefined,
    supported: windows || mac,
    macos: mac,
    macFilter: mac
      ? {
          lock: macKillSwitchLock,
          release: async () =>
            (
              await osascriptElevated(
                macKillSwitchEmergencyRelease,
                'F__K Blocks снимет оставшийся после сбоя фильтр Kill Switch.',
              ).done
            ).code === 0,
        }
      : undefined,
    browserProxyActive: () => !!browsers && ['starting', 'on', 'stopping'].includes(browsers.state.phase),
    cisco: windows
      ? {
          installed: async () => !!(await findCiscoClient()),
          open: async () => {
            const file = await findCiscoClient();
            if (!file) return false;
            const signature = await runCommand(
              powershell,
              powerShellArgs(
                `$env:PSModulePath = "$PSHOME\\Modules"
          $sig = Get-AuthenticodeSignature -LiteralPath $env:FKB_CISCO
          if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -notin @('Cisco Systems, Inc.', 'Cisco Systems, Inc')) { exit 1 }`,
              ),
              15000,
              { FKB_CISCO: file },
            );
            return signature.code === 0 && (await shell.openPath(file)) === '';
          },
        }
      : mac
        ? macCiscoClient
        : undefined,
    killSwitch: windows ? new VpnKillSwitch(runFirewall) : undefined,
    log: (message) => appLog?.write(`[vpn] ${message}`),
    installedPaths: async () => (await catalog.list().catch(() => catalog.cached())).map((item) => item.path),
    readSettings: async () => {
      const { vpn, settings } = await store!.read();
      return { ...vpn, zapretApps: settings.zapretApps ?? [] };
    },
    writeSettings: async ({ zapretApps, ...vpn }) => {
      const { settings } = await store!.read();
      await store!.update({
        vpn,
        ...(zapretApps ? { settings: { ...settings, zapretApps: zapretApps.length ? zapretApps : undefined } } : {}),
      });
    },
    profiles: new VpnProfileStore(path.join(vpnDirectory(), 'profiles.json'), {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (data) => safeStorage.decryptString(data),
    }),
    backends: {
      vless: createSingBoxBackend({
        engineRoot: vpnEngineRoot('sing-box'),
        runDirectory,
        engine: engineFor('sing-box'),
      }),
      awg: createAwgBackend({
        engineRoot: vpnEngineRoot('amneziawg'),
        runDirectory,
        scPath: path.join(system32Dir, 'sc.exe'),
        engine: engineFor('amneziawg'),
      }),
    },
    firewall: windows ? firewall : undefined,
    pickProgram: async () => {
      if (!mainWindow) return null;
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Выберите программу',
        properties: ['openFile'],
        filters: [{ name: 'Программы', extensions: ['exe'] }],
      });
      return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
    },
    pickConfigFile: async () => {
      if (!mainWindow) return null;
      const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Выберите конфигурацию AmneziaWG или список VLESS',
        properties: ['openFile'],
        filters: [{ name: 'Конфигурация', extensions: ['conf', 'txt'] }],
      });
      const file = result.canceled ? undefined : result.filePaths[0];
      if (!file) return null;
      if ((await stat(file)).size > MAX_VPN_IMPORT_BYTES) throw new Error('Файл слишком большой для конфигурации.');
      return { text: await readFile(file, 'utf8'), name: path.basename(file, path.extname(file)) };
    },
    onState: (state: VpnState) => mainWindow?.webContents.send(VpnChannel.state, state),
  });
}

function registerVpnIpc(): void {
  const lists = (value: unknown): VpnAppList => {
    if (value !== 'bypass' && value !== 'blocked' && value !== 'selected')
      throw new TypeError('Неизвестный список программ.');
    return value;
  };
  const text = (value: unknown): string => {
    if (typeof value !== 'string') throw new TypeError('Ожидалась строка.');
    return value;
  };
  // Errors of the manager are already user-readable; unexpected ones become a generic message.
  const guard = async (task: () => Promise<unknown>) => {
    try {
      return await task();
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Не удалось выполнить действие.' };
    }
  };
  handle(VpnChannel.ciscoIsolation, (_e, enabled) => {
    if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error('Некорректное значение.');
    return vpn!.ciscoIsolation(enabled);
  });
  handle(VpnChannel.routeCheck, async (_e, host) => {
    const rules = (await vpn!.getState()).appRoutes ?? [];
    return routeCheck(
      [...new Set([...catalog.paths(), ...rules.map((r) => r.path)])],
      host === undefined ? undefined : text(host),
    );
  });
  handle(VpnChannel.ciscoStatus, async () => {
    if (process.platform === 'darwin') return macCiscoStatus();
    const status = await ciscoStatus(true);
    await vpn!.refreshCisco(status);
    return status;
  });
  handle(VpnChannel.ciscoAction, async (_e, action, host) => {
    if (process.platform === 'darwin') throw new Error('Подключайте Cisco через Cisco Secure Client.');
    if (action !== 'connect' && action !== 'disconnect') throw new Error('Неизвестная команда Cisco.');
    const status = await ciscoAction(action, host === undefined ? undefined : text(host));
    if (action === 'disconnect') await vpn!.refreshCisco(status);
    return status;
  });
  handle(VpnChannel.applyRoutes, (_e, rules) =>
    guard(async () => {
      const result = await vpn!.applyRoutes(rules, catalog.accepts);
      if (process.platform !== 'darwin' && result.ok && orchestrator?.getState().phase === 'on') {
        await browsers?.stop();
        const state = await orchestrator.restart();
        if (state.phase !== 'on') return { ok: false, message: 'Маршруты сохранены. Проверьте запуск zapret.' };
      }
      return result;
    }),
  );
  handle(VpnChannel.openCisco, () => guard(() => vpn!.openCisco()));
  handle(VpnChannel.refreshSubscription, (_e, id) => guard(() => vpn!.refreshSubscription(text(id))));
  handle(VpnChannel.getState, () => vpn!.getState());
  handle(VpnChannel.setExperimental, (_e, enabled) => guard(() => vpn!.setExperimental(enabled === true)));
  handle(VpnChannel.importProfile, (_e, value) => guard(() => vpn!.importProfile(text(value))));
  handle(VpnChannel.importProfileFile, () => guard(() => vpn!.importProfileFile()));
  handle(VpnChannel.removeProfile, (_e, id) => guard(() => vpn!.removeProfile(text(id))));
  handle(VpnChannel.selectProfile, (_e, id) => guard(() => vpn!.selectProfile(text(id))));
  handle(VpnChannel.installedAppIcon, async (_e, file) => {
    if (!catalog.accepts(file)) return null;
    // Explorer returns the generic executable icon for the Store build of ChatGPT.
    if (isChatGptPackage(file)) {
      const logo = path.resolve(path.dirname(file), '../assets/Square44x44Logo.targetsize-32_altform-unplated.png');
      const png = await readFile(logo).catch(() => null);
      if (png && png.length <= 12000 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
        return 'data:image/png;base64,' + png.toString('base64');
    }
    const icon = await app.getFileIcon(file, { size: 'normal' }).catch(() => null);
    const data = icon?.toDataURL();
    return data && data.length <= 16384 && data.startsWith('data:image/png;base64,') ? data : null;
  });
  handle(VpnChannel.listInstalledApps, () => catalog.list());
  handle(VpnChannel.applySandbox, (_e, paths) => guard(() => vpn!.applySandbox(paths, catalog.accepts)));
  handle(VpnChannel.selectInstalledApp, (_e, file) =>
    guard(async () => {
      if (!catalog.accepts(file)) return { ok: false, message: 'Обновите список установленных программ.' };
      return vpn!.addApp('selected', file);
    }),
  );
  handle(VpnChannel.addApp, (_e, list) => guard(() => vpn!.addApp(lists(list))));
  handle(VpnChannel.removeApp, (_e, list, appPath) => guard(() => vpn!.removeApp(lists(list), text(appPath))));
  handle(VpnChannel.setBlockWithFirewall, (_e, enabled) => guard(() => vpn!.setBlockWithFirewall(enabled === true)));
  handle(VpnChannel.setRoutingMode, (_e, mode) => guard(() => vpn!.setRoutingMode(mode as VpnRoutingMode)));
  handle(VpnChannel.setKillSwitch, (_e, enabled) => guard(() => vpn!.setKillSwitch(enabled === true)));
  handle(VpnChannel.setStrictDns, (_e, enabled) => guard(() => vpn!.setStrictDns(enabled === true)));
  handle(VpnChannel.connect, () => guard(() => vpn!.connect()));
  handle(VpnChannel.disconnect, (_e, unblock) => guard(() => vpn!.disconnect(unblock === true)));
}

function registerIpc(): void {
  registerVpnIpc();
  let stoppingBrowsers = 0;
  const stopBrowsers = async (change: () => Promise<ZapretState>) => {
    stoppingBrowsers++;
    try {
      await browsers?.stop();
      return withBrowserState(await change());
    } finally {
      stoppingBrowsers--;
    }
  };
  handle(Channel.inspect, () => inspectBundled());
  handle(Channel.getState, () => withBrowserState(orchestrator!.getState()));
  handle(Channel.setEnabled, async (_event, enabled) => {
    if (typeof enabled !== 'boolean') throw new TypeError('Некорректное значение параметра enabled.');
    if (!enabled && browsers) return stopBrowsers(() => orchestrator!.setEnabled(false));
    return withBrowserState(await orchestrator!.setEnabled(enabled));
  });
  handle(Channel.restart, () => (browsers ? stopBrowsers(() => orchestrator!.restart()) : orchestrator!.restart()));
  handle(Channel.resetGenerated, () => orchestrator!.resetGeneratedStrategy());
  handle(Channel.copyLog, async () => {
    const log = appLog;
    if (!log) return { lines: 0, file: null };
    const header = logHeader({
      version: app.getVersion(),
      platform: process.platform,
      osRelease: os.release(),
      electron: process.versions.electron,
      node: process.versions.node,
      elevated: process.platform === 'win32' ? await isProcessElevated() : null,
      autoSearch: (await store!.read()).settings.autoSearch,
    });
    clipboard.writeText(`${header}\n${log.text()}\n`);
    return { lines: log.size, file: log.file };
  });
  handle(Channel.getSettings, async (): Promise<UserSettings> => (await store!.read()).settings);
  handle(Channel.updateSettings, (_event, settings) => updateSettings(settings));
  handle(Channel.installUpdate, installUpdate);
  handle(Channel.waitForStartup, () => startup);
  handle(Channel.getUpdateState, () => updates!.getState());
  handle(Channel.checkForUpdates, () => updates!.checkNow());
  handle(Channel.openReleasePage, () => updates!.openReleasePage());
  handle(Channel.openDonate, (_event, id) => openDonate(id, (url) => shell.openExternal(url)));
  handle(Channel.dismissUpdate, () => updates!.dismiss());
  handle(Channel.setBrowserProxy, async (_event, enabled, mode) => {
    if (mode !== 'system' && mode !== 'manual') throw new TypeError('Неизвестный режим подключения.');
    if (!browsers || typeof enabled !== 'boolean') throw new Error('Режим браузеров доступен только на macOS.');
    if (enabled) {
      const state = orchestrator?.getState();
      if (shutdown || stoppingBrowsers || state?.phase !== 'on' || !engine?.isRunning())
        throw new Error('Сначала включите локальный прокси.');
      if (vpn?.macSandboxActive) throw new Error('Сначала отключите VPN с маршрутами Sandbox.');
      void browsers.connect(activeExclusions, mode === 'manual', activePacDomains);
    } else await browsers.stop();
    return withBrowserState(orchestrator!.getState());
  });
  handle(Channel.minimize, () => {
    mainWindow?.minimize();
  });
  handle(Channel.toggleMaximize, () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  handle(Channel.close, () => {
    mainWindow?.close();
  });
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
    icon: process.platform === 'darwin' ? undefined : iconPath(),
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
  const guardNavigation = (event: { preventDefault(): void; url: string }) => {
    if (!isAppUrl(event.url, rendererIndex, devServerUrl)) event.preventDefault();
  };
  window.webContents.on('will-navigate', guardNavigation);
  window.webContents.on('will-redirect', guardNavigation);
  window.webContents.on('will-frame-navigate', guardNavigation);
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
      void browsers?.stop();
    }
  });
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
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
          ],
        },
      });
    });
  }
}

/** Longest a quit may wait for the orderly shutdown; the macOS network helper has its own, longer rollback budget. */
const SHUTDOWN_DEADLINE_MS = 10_000;
const SHUTDOWN_DEADLINE_WITH_BROWSERS_MS = 35_000;
let quitAllowed = false;

async function orderlyShutdown(): Promise<void> {
  // Never let a stuck network helper block quitting: BrowserProxy kills it after 20 s, this is the backstop.
  if (browsers) await Promise.race([browsers.stop(), new Promise<void>((resolve) => setTimeout(resolve, 30_000))]);
  await vpn?.close().catch(() => undefined);
  try {
    await orchestrator?.close();
  } catch {
    /* fall through to the hard dispose below */
  }
  try {
    await engine?.dispose();
  } catch {
    /* nothing more can be done at exit */
  }
  await domainMemory?.flush();
}

/**
 * Stops everything exactly once; safe to call from several quit paths. If the orderly shutdown does not finish in
 * time the engine is killed outright, so the process never exits with an engine still holding WinDivert.
 */
function shutdownOnce(): Promise<unknown> {
  if (updateTimer) clearTimeout(updateTimer);
  shutdown ??= createShutdown(
    orderlyShutdown,
    () => {
      console.warn('[shutdown] orderly shutdown timed out; killing the engines');
      engine?.killNow?.();
      vpn?.killNow();
    },
    browsers ? SHUTDOWN_DEADLINE_WITH_BROWSERS_MS : SHUTDOWN_DEADLINE_MS,
  );
  return shutdown.run();
}

/** Sleep, wake-up and a changed network: engines and the tunnel are checked at once instead of after minutes. */
function watchSystemEvents(): void {
  const names = (fingerprint: string) =>
    fingerprint
      .split(';')
      .map((row) => row.split('=')[0])
      .filter(Boolean)
      .join(', ') || 'нет';
  const recheck = (reason: string, networkChanged: boolean) => {
    if (shutdown) return;
    void vpn?.recheck(reason).catch(() => undefined);
    void orchestrator?.recheck(reason, networkChanged).catch(() => undefined);
  };
  powerMonitor.on('suspend', () => appLog?.write('[система] компьютер уходит в сон'));
  powerMonitor.on('resume', () => {
    appLog?.write('[система] компьютер проснулся, через 5 с проверяем движки и туннель');
    // Wi-Fi and the adapters need a moment to come back.
    setTimeout(() => recheck('пробуждение', false), 5000).unref();
  });
  watchNetwork({
    onChange: (from, to) => {
      appLog?.write(`[система] сеть изменилась: ${names(from)} → ${names(to)}`);
      recheck('смена сети', true);
    },
  });
}

// Windows end-to-end run only (a build made with FKB_E2E_BUILD=1): a fixed data folder, so a killed app can be restarted on it.
if (e2eRequested() && process.env.FKB_E2E_USERDATA) app.setPath('userData', process.env.FKB_E2E_USERDATA);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  app.on('before-quit', (event) => {
    // Quitting is held back for as long as the shutdown runs, however many times quit is requested; only the
    // quit issued after it has finished (or timed out) goes through, and app.exit() cannot be vetoed.
    if (quitAllowed) return;
    event.preventDefault();
    void shutdownOnce().finally(() => {
      quitAllowed = true;
      app.exit(0);
    });
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  app.on('will-quit', () => {
    ipcMain.removeAllListeners();
  });

  void app.whenReady().then(async () => {
    hardenSession();
    // A packaged bundle carries icon.icns; the stock Electron bundle used in development needs it set explicitly.
    if (process.platform === 'darwin' && !app.isPackaged) {
      app.dock?.setIcon(path.join(app.getAppPath(), 'out', 'macos', 'icon.png'));
    }
    store = new PreferencesStore(preferencesFile());
    if (process.platform === 'win32') {
      domainMemory = new DomainMemory(app.getPath('userData'));
      await domainMemory.load();
    }
    orchestrator = createOrchestrator();
    vpn = createVpnManager();
    void vpn.initialize().catch(() => undefined);
    if (process.platform === 'win32') {
      let checking = false;
      const checkCisco = async () => {
        if (checking || shutdown || !vpn) return;
        checking = true;
        try {
          if ((await store!.read()).vpn.ciscoApps?.length) await vpn.refreshCisco(await ciscoStatus());
        } catch {
          /* Keep the last firewall rules and retry. */
        } finally {
          checking = false;
        }
      };
      void checkCisco();
      setInterval(() => void checkCisco(), 30000).unref();
    }
    watchSystemEvents();
    updates = createUpdateChecker();
    registerIpc();
    mainWindow = createWindow();
    const win = mainWindow;
    let startupState = 'pending';
    if (e2eBuild() && e2eRequested()) {
      const { startE2eControl } = await import('./e2e-control');
      await startE2eControl({
        userData: app.getPath('userData'),
        isPackaged: app.isPackaged,
        orchestrator: () => orchestrator,
        vpn: () => vpn,
        engine: () => engine,
        loadPlan,
        inspect: inspectBundled,
        hostlists: currentHostlists,
        appLog: () => appLog?.text() ?? '',
        startup: () => startupState,
        updateSettings,
        scanApps: scanInstalledApps,
        quit: () => app.quit(),
      });
    }
    win.once('ready-to-show', () => (startupState = 'window'));
    startup = whenWindowReady(win, WINDOW_READY_TIMEOUT_MS, () =>
      appLog?.write('Окно не подтвердило отрисовку за 15 с: запуск продолжается без ожидания.'),
    )
      .then(() => updates!.checkBeforeLaunch())
      .catch(() => undefined);
    await startup;
    startupState = 'done';
    if (shutdown || win.isDestroyed()) return;
    if (!(e2eRequested() && process.env.FKB_E2E_MANUAL_INIT)) void orchestrator.initialize().catch(() => undefined);
    updateTimer = setInterval(() => void updates?.checkIfDue().catch(() => undefined), 60 * 60 * 1000);
    updateTimer.unref();
  });
}
