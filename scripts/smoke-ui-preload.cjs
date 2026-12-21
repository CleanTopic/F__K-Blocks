// Preload for scripts/smoke-ui.cjs and scripts/screenshot-ui.cjs: exposes a mock of the `ZapretApi`
// contract (src/shared/contracts.ts) instead of the real IPC bridge, so the built renderer can be
// exercised without the main process, winws2 or Windows.
// The page URL may carry `?scenario=demo` to start with sample data (used for the screenshots).
const { contextBridge } = require('electron');

const scenario = new URLSearchParams(globalThis.location.search).get('scenario') || 'smoke';
// `readme` is `demo` plus a connected VPN and named programs with icons (scripts/screenshot-readme.cjs).
const readme = scenario === 'readme';
const demo = scenario === 'demo' || readme;

const probe = (serviceId, service, target, ok, protocol = 'HTTP/1.1', decisive = true) => ({
  serviceId,
  service,
  decisive,
  target,
  protocol,
  ok,
  latencyMs: ok ? 80 : null,
  detail: ok ? '' : 'Таймаут',
});

const smokeProbes = [
  probe('discord', 'Discord', 'discord.com', true),
  probe('youtube', 'YouTube', 'www.youtube.com', true),
];
const demoProbes = [
  ...smokeProbes,
  probe('discord', 'Discord Gateway', 'gateway.discord.gg', true, 'HTTP/1.1', false),
  probe('svc-steam', 'Steam', 'store.steampowered.com', true),
];

// A strategy found by the automatic search (blockcheck2 algorithm); the smoke scenario "finds" it on the first start.
const foundStrategy = {
  id: 'auto-1cf8dd97',
  name: 'multisplit, позиция midsld',
  args: ['--lua-desync=multisplit:pos=midsld'],
  createdAt: '2026-12-18T10:00:00.000Z',
  zapretVersion: 'v1.0.4',
};
let generated = demo ? foundStrategy : null;

const offState = {
  phase: 'off',
  enabled: false,
  detail: 'Нажмите кнопку, чтобы запустить проверку.',
  strategy: null,
  progress: null,
  report: { status: 'ready', installation: { winws2Path: 'winws2.exe' } },
  results: [],
  generatedStrategy: null,
};
const testingState = {
  ...offState,
  phase: 'testing',
  detail: 'Проверяем доступность сервисов',
  strategy: 'smoke-1',
  progress: { current: 1, total: 2 },
};
const generatingState = {
  ...offState,
  phase: 'generating',
  detail: 'Готовые стратегии не подошли. Автоподбор: вариант 1 из 3.',
  strategy: 'Начало пакета ×1, 0,1',
  progress: { current: 1, total: 3 },
};
const onState = {
  ...offState,
  phase: 'on',
  enabled: true,
  detail: 'Обход работает',
  strategy: demo ? foundStrategy.name : 'smoke-1',
  results: demo ? demoProbes : smokeProbes,
};
// Every state carries the strategy the search found so far (null until the smoke flow "finds" one).
const withGenerated = (next) => ({ ...next, generatedStrategy: generated });

let settings = demo
  ? {
      builtin: { discord: true, youtube: true },
      services: [
        {
          id: 'svc-steam',
          name: 'Steam',
          domains: ['steampowered.com', 'steamcommunity.com', 'steamstatic.com'],
          url: 'https://store.steampowered.com/',
          enabled: true,
        },
        {
          id: 'svc-epic',
          name: 'Epic Games',
          domains: ['epicgames.com', 'unrealengine.com'],
          url: null,
          enabled: false,
        },
      ],
      exclusions: ['gosuslugi.ru', 'sberbank.ru'],
      autoSearch: 'fast',
    }
  : { builtin: { discord: true, youtube: true }, services: [], exclusions: [], autoSearch: 'fast' };

// Update check mock: the smoke scenario starts with a newer release announced, the demo with none.
const release = {
  status: 'available',
  version: '9.9.9',
  url: 'https://github.com/CleanTopic/F__K-Blocks/releases/tag/v9.9.9',
  notes: 'Исправления и улучшения подбора.',
};
let update = demo ? { status: 'none' } : release;
const updateListeners = new Set();

let state = withGenerated(demo ? onState : offState);
let nextId = 1;
const listeners = new Set();
const calls = [];
const payloads = [];
const emit = (next) => {
  state = next;
  listeners.forEach((listener) => listener(state));
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Simplified imitation of the validation done by the main process (src/shared/settings.ts).
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i;
function validate(input) {
  const issues = [];
  const next = {
    builtin: { ...input.builtin },
    ...(input.zapretApps?.length ? { zapretApps: [...input.zapretApps] } : {}),
    services: [],
    exclusions: [],
    useGitHubLogin: input.useGitHubLogin === true,
    autoSearch: input.autoSearch === 'full' ? 'full' : 'fast',
  };
  input.services.forEach((raw, index) => {
    const at = `services.${index}`;
    const name = String(raw.name ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!name) issues.push({ path: `${at}.name`, message: 'Укажите название сервиса.' });
    const domains = [];
    (raw.domains ?? []).forEach((value, domainIndex) => {
      const domain = String(value).trim().toLowerCase();
      if (!DOMAIN.test(domain)) {
        issues.push({
          path: `${at}.domains.${domainIndex}`,
          message: `«${value}»: нужен полный домен, например example.com.`,
        });
      } else if (!domains.includes(domain)) domains.push(domain);
    });
    if (!(raw.domains ?? []).length) issues.push({ path: `${at}.domains`, message: 'Укажите хотя бы один домен.' });
    const url = raw.url ? String(raw.url).trim() : null;
    if (url && !/^https?:\/\//i.test(url)) {
      issues.push({ path: `${at}.url`, message: 'Адрес проверки должен начинаться с http:// или https://.' });
    }
    next.services.push({ id: raw.id || `svc-mock-${nextId++}`, name, domains, url, enabled: raw.enabled !== false });
  });
  input.exclusions.forEach((value, index) => {
    const domain = String(value).trim().toLowerCase();
    if (!DOMAIN.test(domain)) {
      issues.push({ path: `exclusions.${index}`, message: `«${value}»: нужен полный домен, например example.com.` });
    } else if (!next.exclusions.includes(domain)) next.exclusions.push(domain);
  });
  return { next, issues };
}

// Experimental VPN mock (src/shared/contracts.ts VpnApi): in-memory profiles and program lists.
const vpnListeners = new Set();
const vpnApps = ['C:\\Games\\Game.exe', 'C:\\Tools\\Tracker.exe', 'C:\\Apps\\Chat.exe'];
let vpnState = {
  phase: 'off',
  detail: '',
  supported: true,
  engineInstalled: true,
  ciscoInstalled: true,
  appRoutes: [],
  killSwitchActive: false,
  settings: {
    experimental: false,
    activeProfileId: null,
    routingMode: 'all',
    selectedApps: [],
    killSwitch: true,
    strictDns: true,
    bypassApps: [],
    blockedApps: [],
    blockWithFirewall: false,
  },
  profiles: [],
  log: [],
};
// Made-up programs for the README pictures: a coloured square with the first letter stands in for the icon.
const readmeApps = [
  ['ChatGPT', '#10a37f'],
  ['Firefox', '#e66000'],
  ['Steam', '#1b2838'],
  ['Edge', '#0f7bc4'],
  ['Explorer', '#d9a520'],
  ['Notepad', '#4a8fd0'],
  ['PowerShell', '#2b4b9b'],
  ['Discord', '#5865f2'],
  ['Telegram', '#29a3e0'],
].map(([name, color]) => ({
  name,
  path: `C:/Apps/${name}/${name}.exe`,
  icon:
    'data:image/svg+xml,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><text x="16" y="22" font-size="17" font-family="Arial" font-weight="700" text-anchor="middle" fill="#fff">${name[0]}</text></svg>`,
    ),
}));
if (readme) {
  const picked = readmeApps.slice(0, 2).map((app) => app.path);
  const base = { kind: 'vless', summary: 'Reality · xtls-rprx-vision', subscriptionId: 'eu', subscription: 'Европа' };
  Object.assign(vpnState, {
    phase: 'on',
    detail: 'Подключено.',
    killSwitchActive: true,
    appRoutes: picked.map((path) => ({ path, route: 'vless' })),
    profiles: [
      { ...base, id: 'nl', name: 'Амстердам', endpoint: 'nl.example.org:443' },
      { ...base, id: 'de', name: 'Берлин', endpoint: 'de.example.org:443' },
      { ...base, id: 'fi', name: 'Хельсинки', endpoint: 'fi.example.org:443' },
    ],
    log: ['sing-box started', 'inbound/tun[tun-in]: started'],
  });
  Object.assign(vpnState.settings, {
    experimental: true,
    activeProfileId: 'nl',
    routingMode: 'selected',
    selectedApps: picked,
  });
}
const vpnEmit = (next) => {
  vpnState = { ...vpnState, ...next };
  vpnListeners.forEach((listener) => listener(clone(vpnState)));
};
const vpnListKey = { bypass: 'bypassApps', blocked: 'blockedApps', selected: 'selectedApps' };
const vpnOk = () => ({ ok: true, state: clone(vpnState) });
const vpnSettings = (patch) => vpnEmit({ settings: { ...vpnState.settings, ...patch } });
let ciscoConnected = false;
let isolated = false;
const ciscoStatus = () => ({
  installed: true,
  connected: ciscoConnected,
  ipv4Mode: 'Split Include',
  ipv6Mode: 'Drop All Traffic',
  addresses: ciscoConnected ? ['10.90.0.2'] : [],
});
const vpn = {
  ciscoStatus: async () => ciscoStatus(),
  ciscoIsolation: async (enabled) => {
    if (enabled !== undefined) isolated = enabled;
    return { enabled: isolated, active: isolated && ciscoConnected };
  },
  routeCheck: async (host) => ({
    apps: [{ path: 'C:/Apps/Test78.exe', count: 3, adapters: ['Ethernet 2'] }],
    sites: host
      ? [
          { host, address: '192.0.2.3', adapter: 'Ethernet 2' },
          { host: 'api.ipify.org', address: '192.0.2.1', adapter: 'Wi-Fi', publicIp: '203.0.113.1' },
        ]
      : [],
  }),
  ciscoAction: async (action, host) => {
    calls.push('vpn:cisco:' + action + (host ? ':' + host : ''));
    ciscoConnected = action === 'connect';
    return { installed: true, connected: false, addresses: [] };
  },
  applyRoutes: async (appRoutes) => {
    calls.push('vpn:routes:' + appRoutes.map((r) => r.route).join(','));
    vpnEmit({ appRoutes });
    vpnSettings({ selectedApps: appRoutes.filter((r) => r.route === 'vless').map((r) => r.path) });
    return vpnOk();
  },
  applySandbox: async (selectedApps) => {
    calls.push('vpn:applySandbox:' + selectedApps.length);
    vpnSettings({ selectedApps, routingMode: selectedApps.length ? 'selected' : 'all', killSwitch: true });
    vpnEmit({ killSwitchActive: selectedApps.length > 0 });
    return vpnOk();
  },
  listInstalledApps: async () =>
    readme
      ? readmeApps
      : Array.from({ length: 80 }, (_, i) => ({ name: 'Demo ' + i, path: 'C:/Apps/Test' + i + '.exe', icon: null })),
  installedAppIcon: async (file) =>
    readmeApps.find((app) => app.path === file)?.icon ??
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  getState: async () => (calls.push('vpn:getState'), clone(vpnState)),
  setExperimental: async (enabled) => {
    calls.push(`vpn:setExperimental:${enabled}`);
    vpnSettings({ experimental: enabled });
    return vpnOk();
  },
  openCisco: async () => (calls.push('vpn:openCisco'), vpnOk()),
  refreshSubscription: async (id) => (calls.push('vpn:refreshSubscription:' + id), vpnOk()),
  importProfile: async (text) => {
    calls.push('vpn:importProfile');
    if (text === 'https://example.org/sub/mock') {
      const base = { kind: 'vless', summary: 'TLS', subscriptionId: 'mock', subscription: 'Europe' };
      vpnEmit({
        profiles: [
          ...vpnState.profiles,
          { ...base, id: 'nl', name: 'NL Amsterdam', endpoint: 'nl.example.org:443' },
          { ...base, id: 'de', name: '🇩🇪 Berlin', endpoint: 'de.example.org:443' },
        ],
      });
      return { ...vpnOk(), added: 2, skipped: 1 };
    }
    if (!String(text).startsWith('vless://')) {
      return { ok: false, message: 'Не похоже ни на ссылку vless://, ни на конфигурацию AmneziaWG.' };
    }
    const id = `vpn-mock${String(vpnState.profiles.length + 1).padStart(6, '0')}`;
    const profile = {
      id,
      name: 'Мой сервер',
      kind: 'vless',
      endpoint: 'vpn.example.com:443',
      summary: 'Reality · xtls-rprx-vision · tcp',
    };
    vpnEmit({ profiles: [...vpnState.profiles, profile] });
    if (!vpnState.settings.activeProfileId) vpnSettings({ activeProfileId: id });
    return vpnOk();
  },
  importProfileFile: async () => (calls.push('vpn:importProfileFile'), { ok: false, message: '' }),
  removeProfile: async (id) => {
    calls.push('vpn:removeProfile');
    vpnEmit({ profiles: vpnState.profiles.filter((profile) => profile.id !== id) });
    vpnSettings({ activeProfileId: vpnState.profiles[0]?.id ?? null });
    return vpnOk();
  },
  selectProfile: async (id) => (calls.push('vpn:selectProfile'), vpnSettings({ activeProfileId: id }), vpnOk()),
  addApp: async (list) => {
    calls.push(`vpn:addApp:${list}`);
    const path = vpnApps.shift();
    if (!path) return { ok: false, message: '' };
    const key = vpnListKey[list];
    vpnSettings({ [key]: [...vpnState.settings[key], path] });
    if (list === 'selected') vpnEmit({ appRoutes: [...vpnState.appRoutes, { path, route: 'vless' }] });
    return vpnOk();
  },
  removeApp: async (list, path) => {
    calls.push(`vpn:removeApp:${list}`);
    const key = vpnListKey[list];
    vpnSettings({ [key]: vpnState.settings[key].filter((item) => item !== path) });
    return vpnOk();
  },
  setBlockWithFirewall: async (enabled) => (
    calls.push('vpn:setBlockWithFirewall'),
    vpnSettings({ blockWithFirewall: enabled }),
    vpnOk()
  ),
  setRoutingMode: async (mode) => (
    calls.push(`vpn:setRoutingMode:${mode}`),
    vpnSettings({ routingMode: mode }),
    vpnOk()
  ),
  setKillSwitch: async (enabled) => (
    calls.push(`vpn:setKillSwitch:${enabled}`),
    vpnSettings({ killSwitch: enabled }),
    vpnOk()
  ),
  setStrictDns: async (enabled) => (
    calls.push(`vpn:setStrictDns:${enabled}`),
    vpnSettings({ strictDns: enabled }),
    vpnOk()
  ),
  connect: async () => {
    calls.push('vpn:connect');
    vpnEmit({ phase: 'starting', detail: 'Подключаем…' });
    await sleep(200);
    const protectedPrograms = vpnState.settings.killSwitch && vpnState.settings.routingMode === 'selected';
    vpnEmit({
      phase: 'on',
      detail: 'Подключено.',
      killSwitchActive: protectedPrograms,
      log: ['INFO sing-box started (0.1s)'],
    });
    return vpnOk();
  },
  disconnect: async () => {
    calls.push('vpn:disconnect');
    vpnEmit({ phase: 'off', detail: '', killSwitchActive: false });
    return vpnOk();
  },
  onState: (listener) => {
    vpnListeners.add(listener);
    return () => vpnListeners.delete(listener);
  },
};

contextBridge.exposeInMainWorld('zapret', {
  vpn,
  inspect: async () => ({}),
  getState: async () => state,
  setEnabled: async (enabled) => {
    calls.push(`setEnabled:${enabled}`);
    if (enabled) {
      emit(withGenerated(testingState));
      await sleep(300);
      // The ready-made strategies fail in the smoke scenario: the automatic search runs and finds one.
      emit(withGenerated(generatingState));
      await sleep(500);
      generated ??= foundStrategy;
      emit(withGenerated({ ...onState, strategy: generated.name }));
    } else {
      emit(withGenerated(offState));
    }
    return state;
  },
  restartSelection: async () => {
    calls.push('restartSelection');
    emit(withGenerated(testingState));
    await sleep(300);
    emit(withGenerated(onState));
    return state;
  },
  resetGeneratedStrategy: async () => {
    calls.push('resetGeneratedStrategy');
    generated = null;
    emit(withGenerated(state));
    return state;
  },
  getSettings: async () => {
    calls.push('getSettings');
    return clone(settings);
  },
  updateSettings: async (input) => {
    calls.push('updateSettings');
    payloads.push(clone(input));
    const { next, issues } = validate(input);
    if (issues.length) return { ok: false, issues };
    settings = next;
    return { ok: true, settings: clone(settings) };
  },
  onState: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  waitForStartup: () => sleep(demo ? 0 : 650),
  getUpdateState: async () => (calls.push('getUpdateState'), update),
  checkForUpdates: async () => {
    calls.push('checkForUpdates');
    await sleep(100);
    return update;
  },
  installUpdate: async () => {
    calls.push('installUpdate');
    await sleep(350);
    return false;
  },
  openReleasePage: async () => (calls.push('openReleasePage'), update.status === 'available'),
  openDonate: async () => (calls.push('openDonate'), false),
  dismissUpdate: async () => {
    calls.push('dismissUpdate');
    update = { status: 'none' };
    updateListeners.forEach((listener) => listener(update));
    return update;
  },
  onUpdateState: (listener) => {
    updateListeners.add(listener);
    return () => updateListeners.delete(listener);
  },
  minimize: async () => void calls.push('minimize'),
  toggleMaximize: async () => (calls.push('toggleMaximize'), true),
  close: async () => void calls.push('close'),
});
// Separate object so the test can read which window/state commands the UI issued.
contextBridge.exposeInMainWorld('smokeProbe', {
  calls: () => [...calls],
  payloads: () => clone(payloads),
  // Simulates the engine dying (or the app restarting) with the kill-switch rules still installed.
  vpnBlocked: () =>
    vpnEmit({
      phase: 'blocked',
      detail: 'Интернет для выбранных программ заблокирован: VPN не подключён.',
      killSwitchActive: true,
    }),
});
