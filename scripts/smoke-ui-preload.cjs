// Preload for scripts/smoke-ui.cjs and scripts/screenshot-ui.cjs: exposes a mock of the `ZapretApi`
// contract (src/shared/contracts.ts) instead of the real IPC bridge, so the built renderer can be
// exercised without the main process, winws2 or Windows.
// The page URL may carry `?scenario=demo` to start with sample data (used for the screenshots).
const { contextBridge } = require('electron');

const scenario = new URLSearchParams(globalThis.location.search).get('scenario') || 'smoke';
const demo = scenario === 'demo';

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
      checkUpdates: true,
      autoSearch: 'fast',
    }
  : { builtin: { discord: true, youtube: true }, services: [], exclusions: [], checkUpdates: true, autoSearch: 'fast' };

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
    services: [],
    exclusions: [],
    checkUpdates: input.checkUpdates !== false,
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

contextBridge.exposeInMainWorld('zapret', {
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
  getUpdateState: async () => (calls.push('getUpdateState'), update),
  checkForUpdates: async () => {
    calls.push('checkForUpdates');
    await sleep(100);
    return update;
  },
  openReleasePage: async () => (calls.push('openReleasePage'), update.status === 'available'),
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
contextBridge.exposeInMainWorld('smokeProbe', { calls: () => [...calls], payloads: () => clone(payloads) });
