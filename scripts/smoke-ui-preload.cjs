// Preload for scripts/smoke-ui.cjs: exposes a mock of the `ZapretApi` contract
// (src/shared/contracts.ts) instead of the real IPC bridge, so the built renderer can be
// exercised without the main process, winws2 or Windows.
const { contextBridge } = require('electron');

const probes = [
  { service: 'Discord', target: 'discord.com', protocol: 'https', ok: true, latencyMs: 80, detail: '' },
  { service: 'YouTube', target: 'youtube.com', protocol: 'https', ok: true, latencyMs: null, detail: '' },
];
const offState = {
  phase: 'off',
  enabled: false,
  detail: 'Нажмите кнопку, чтобы запустить проверку.',
  strategy: null,
  progress: null,
  report: { status: 'ready' },
  results: [],
};
const testingState = {
  ...offState,
  phase: 'testing',
  detail: 'Проверяем доступность сервисов',
  strategy: 'smoke-1',
  progress: { current: 1, total: 2 },
};
const onState = {
  ...offState,
  phase: 'on',
  enabled: true,
  detail: 'Обход работает',
  strategy: 'smoke-1',
  results: probes,
};

let state = offState;
const listeners = new Set();
const calls = [];
const emit = (next) => {
  state = next;
  listeners.forEach((listener) => listener(state));
};

contextBridge.exposeInMainWorld('zapret', {
  inspect: async () => ({}),
  getState: async () => state,
  setEnabled: async (enabled) => {
    calls.push(`setEnabled:${enabled}`);
    if (enabled) {
      emit(testingState);
      await new Promise((resolve) => setTimeout(resolve, 600));
      emit(onState);
    } else {
      emit(offState);
    }
    return state;
  },
  onState: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  minimize: async () => void calls.push('minimize'),
  toggleMaximize: async () => (calls.push('toggleMaximize'), true),
  close: async () => void calls.push('close'),
});
// Separate object so the test can read which window/state commands the UI issued.
contextBridge.exposeInMainWorld('smokeProbe', { calls: () => [...calls] });
