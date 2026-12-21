import { describe, expect, it, vi } from 'vitest';
import type { Strategy } from '../engine/strategies';
import { PROBE_CONCURRENCY, PROBE_TIMEOUT_MS } from '../shared/config';
import type { InspectionReport, ProbeReport, ProbeResult } from '../shared/contracts';
import { buildServicePlan, type ServicePlan } from '../shared/service-plan';
import { defaultSettings, validateSettings } from '../shared/settings';
import { runServiceProbes } from '../diagnostics/probes';
import { customProbeBudgetMs, NO_SERVICES_MESSAGE, ZapretOrchestrator, type EngineController } from './orchestrator';

const report = {
  status: 'ready',
  luaInitArgs: ['a', 'b'],
  installation: { root: '/r' },
  checks: [],
} as unknown as InspectionReport;
const strategies: Strategy[] = [
  { id: 's1', name: 'One', args: [] },
  { id: 's2', name: 'Two', args: [] },
];

function fakeEngine() {
  let running = false;
  const started: string[] = [];
  const engine: EngineController = {
    async start(id) {
      started.push(id);
      running = true;
    },
    async stop() {
      running = false;
    },
    async dispose() {
      running = false;
    },
    isRunning: () => running,
    onExit: () => () => undefined,
  };
  return { engine, started };
}

/** Probe fake: `working` lists the strategies under which a given service answers. */
function setup(settingsPatch: unknown, availability: Record<string, string[]>) {
  const { settings } = validateSettings({ ...defaultSettings(), ...(settingsPatch as object) }, () => 'svc-x');
  const plan: ServicePlan = buildServicePlan(settings);
  const { engine, started } = fakeEngine();
  let current = '';
  const writes: unknown[] = [];
  const orchestrator = new ZapretOrchestrator({
    inspect: async () => report,
    loadPlan: async () => plan,
    strategies: () => strategies,
    engine: {
      ...engine,
      start: async (id, signal) => {
        current = id;
        await engine.start(id, signal);
      },
    },
    probe: (signal, usedPlan): Promise<ProbeReport> =>
      runServiceProbes(
        signal,
        async (job) => ({
          ok:
            (availability[job.target.serviceId] ?? ['s1', 's2']).includes(current) ||
            job.target.serviceId === 'control',
          detail: '',
        }),
        () => true,
        usedPlan,
      ),
    readPreferences: async () => ({ enabled: false, lastStrategy: null }),
    writePreferences: async (value) => {
      writes.push(value);
    },
    log: () => undefined,
  });
  return { orchestrator, started, writes, plan };
}

describe('macOS strategy selection', () => {
  it.each(['fast', 'full'] as const)(
    'checks the bundle once at launch and uses the %s request budget',
    async (autoSearch) => {
      const { engine, started } = fakeEngine();
      const inspect = vi.fn(async () => ({ ...report, installation: { ...report.installation, macProxyPort: 19876 } }));
      const plan = buildServicePlan({ ...defaultSettings(), autoSearch });
      const requests = vi.fn(async () => ({ ok: true, detail: '' }));
      const orchestrator = new ZapretOrchestrator({
        inspect,
        loadPlan: async () => plan,
        strategies: () => strategies,
        engine,
        probe: (signal, usedPlan) => runServiceProbes(signal, requests, () => true, usedPlan, 'web'),
        readPreferences: async () => ({ enabled: true, lastStrategy: 's2' }),
        writePreferences: async () => {},
        log: () => {},
      });
      expect((await orchestrator.initialize()).phase).toBe('on');
      expect(started).toEqual(['s2']);
      expect(inspect).toHaveBeenCalledOnce();
      expect(requests).toHaveBeenCalledTimes(autoSearch === 'fast' ? 2 : 4);
      await orchestrator.restart();
      expect(inspect).toHaveBeenCalledTimes(2);
      await orchestrator.setEnabled(false);
    },
  );
});

describe('strategy selection with user services', () => {
  it('keeps global services behind the app guard when direct routes are present', async () => {
    const { orchestrator, started, plan } = setup({}, {});
    plan.zapretExcludedApps = ['C:\\Apps\\Direct.exe'];
    const state = await orchestrator.setEnabled(true);
    expect(started).toEqual(['app-auto']);
    expect(state.phase).toBe('on');
    expect(state.detail).toContain('Исключения программ активны');
    await orchestrator.setEnabled(false);
  });
  it('uses the selected programs even without service checks and does not claim that probes passed', async () => {
    const { orchestrator, started } = setup(
      { builtin: { discord: false, youtube: false }, zapretApps: ['C:\\Apps\\Demo.exe'] },
      {},
    );
    const state = await orchestrator.setEnabled(true);
    expect(started).toEqual(['app-auto']);
    expect(state).toMatchObject({ phase: 'on', strategy: 'Автоподбор для приложений', results: [] });
    expect(state.detail).toContain('Ожидаем трафик');
    await orchestrator.setEnabled(false);
  });
  it('accepts a strategy only when all enabled services are available', async () => {
    const { orchestrator, started, writes } = setup(
      { services: [{ name: 'Steam', domains: ['steampowered.com'], url: null, enabled: true }] },
      { discord: ['s1', 's2'], youtube: ['s1', 's2'], 'svc-x': ['s2'] },
    );
    const state = await orchestrator.setEnabled(true);
    expect(started).toEqual(['s1', 's2']);
    expect(state.phase).toBe('on');
    expect(state.strategy).toBe('Two');
    expect(writes).toEqual([{ enabled: true, lastStrategy: 's2', generatedStrategy: null }]);
  });

  it('ignores a failing service that is switched off', async () => {
    const { orchestrator, started } = setup(
      { builtin: { discord: false, youtube: true } },
      { discord: [], youtube: ['s1'] },
    );
    const state = await orchestrator.setEnabled(true);
    expect(started).toEqual(['s1']);
    expect(state.phase).toBe('on');
  });

  it('fails with a clear message when no strategy makes every enabled service available', async () => {
    const { orchestrator, started } = setup(
      { services: [{ name: 'Steam', domains: ['steampowered.com'], url: null, enabled: true }] },
      { discord: ['s1', 's2'], youtube: ['s1', 's2'], 'svc-x': [] },
    );
    const state = await orchestrator.setEnabled(true);
    expect(started).toEqual(['s1', 's2']);
    expect(state.phase).toBe('error');
    expect(state.detail).toContain('Discord, YouTube, Steam');
  });

  it('reports an error without starting the engine when no service is enabled', async () => {
    const { orchestrator, started } = setup({ builtin: { discord: false, youtube: false } }, {});
    const state = await orchestrator.setEnabled(true);
    expect(state.phase).toBe('error');
    expect(state.detail).toBe(NO_SERVICES_MESSAGE);
    expect(started).toEqual([]);
  });

  it('restart() stops the engine and selects again', async () => {
    const { orchestrator, started } = setup({}, {});
    await orchestrator.setEnabled(true);
    const state = await orchestrator.restart();
    expect(state.phase).toBe('on');
    expect(started).toEqual(['s1', 's1']);
  });
});

describe('customProbeBudgetMs', () => {
  const targets = (count: number) => ({
    targets: Array.from({ length: count }, () => ({
      serviceId: 'x',
      service: 'x',
      hostname: 'a.com',
      reachOnly: true,
    })),
  });
  it('adds no time without custom targets and grows with their number', () => {
    expect(customProbeBudgetMs({ targets: [] }, 3)).toBe(0);
    expect(customProbeBudgetMs(targets(PROBE_CONCURRENCY), 3)).toBe(PROBE_TIMEOUT_MS * 3);
    expect(customProbeBudgetMs(targets(PROBE_CONCURRENCY + 1), 3)).toBe(PROBE_TIMEOUT_MS * 6);
  });
});

describe('probe results of custom services', () => {
  it('run a single HTTP probe per planned target and mark it decisive', async () => {
    const { settings } = validateSettings(
      { services: [{ name: 'Steam', domains: ['steampowered.com'], url: null, enabled: true }] },
      () => 'svc-x',
    );
    const seen: Array<[string, string]> = [];
    const probe = await runServiceProbes(
      new AbortController().signal,
      async (job) => {
        seen.push([job.target.hostname, job.protocol]);
        return { ok: true, detail: '' };
      },
      () => true,
      buildServicePlan(settings),
    );
    expect(seen.filter(([host]) => host === 'steampowered.com')).toEqual([['steampowered.com', 'HTTP/1.1']]);
    const custom = probe.results.filter((result: ProbeResult) => result.serviceId === 'svc-x');
    expect(custom).toHaveLength(1);
    expect(custom[0]).toMatchObject({ decisive: true, service: 'Steam' });
    expect(probe.ok).toBe(true);
    expect(probe.summary).toContain('Steam');
  });

  it('are not ok when one of the services fails, and never ok for an empty plan', async () => {
    const { settings } = validateSettings(
      { services: [{ name: 'Steam', domains: ['steampowered.com'], url: null, enabled: true }] },
      () => 'svc-x',
    );
    const failing = await runServiceProbes(
      new AbortController().signal,
      async (job) => ({ ok: job.target.serviceId !== 'svc-x', detail: '' }),
      () => true,
      buildServicePlan(settings),
    );
    expect(failing.ok).toBe(false);
    const empty = await runServiceProbes(
      new AbortController().signal,
      async () => ({ ok: true, detail: '' }),
      () => true,
      { targets: [], checked: [] },
    );
    expect(empty.ok).toBe(false);
    expect(Number.isFinite(empty.score)).toBe(true);
  });
});
