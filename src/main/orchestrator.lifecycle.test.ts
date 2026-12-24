import { buildServicePlan, type ServicePlan } from '../shared/service-plan';
import { defaultSettings } from '../shared/settings';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Strategy } from '../engine/strategies';
import type { InspectionReport, ProbeReport, ZapretPhase, ZapretState } from '../shared/contracts';
import { ZapretOrchestrator, type EngineController } from './orchestrator';

/* ------------------------------------------------------------------ fakes */

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

class FakeEngine implements EngineController {
  running = false;
  startCalls: string[] = [];
  stopCalls = 0;
  disposeCalls = 0;
  logLines: string[] = [];
  exitOnStop = false;
  startImpl: ((id: string, signal: AbortSignal) => Promise<void>) | null = null;
  stopImpl: (() => Promise<void>) | null = null;
  private listeners = new Set<(code: number | null) => void>();

  async start(id: string, signal: AbortSignal): Promise<void> {
    this.startCalls.push(id);
    if (this.startImpl) await this.startImpl(id, signal);
    this.running = true;
  }
  async stop(): Promise<void> {
    this.stopCalls++;
    this.running = false;
    if (this.exitOnStop) this.emitExit(0);
    await this.stopImpl?.();
  }
  async dispose(): Promise<void> {
    this.disposeCalls++;
    this.running = false;
  }
  isRunning(): boolean {
    return this.running;
  }
  onExit(listener: (code: number | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  getLog(): string[] {
    return this.logLines;
  }
  get listenerCount(): number {
    return this.listeners.size;
  }
  emitExit(code: number | null): void {
    this.running = false;
    for (const listener of [...this.listeners]) listener(code);
  }
}

const strategy = (id: string): Strategy => ({ id, name: `Strategy ${id.toUpperCase()}`, args: [`--${id}`] });
const report = (overrides: Partial<InspectionReport> = {}): InspectionReport => ({
  installation: { root: '/bundle', winws2Path: '/bundle/winws2.exe', luaFiles: [], source: 'bundled' },
  checks: [],
  status: 'ready',
  luaInitArgs: ['--lua-init=a', '--lua-init=b'],
  checkedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});
/** Default plan: the built-in services enabled, no custom ones. */
const servicePlan = (): ServicePlan => buildServicePlan(defaultSettings());
const probeOk = (summary = 'Все сервисы доступны.'): ProbeReport => ({
  ok: true,
  score: 1,
  offline: false,
  summary,
  results: [
    {
      serviceId: 'discord',
      decisive: true,
      service: 'Discord',
      target: 'discord.com',
      protocol: 'http',
      ok: true,
      latencyMs: 10,
      detail: 'ok',
    },
  ],
});
const probeFail = (overrides: Partial<ProbeReport> = {}): ProbeReport => ({
  ok: false,
  score: 0,
  offline: false,
  summary: 'Discord недоступен.',
  results: [],
  ...overrides,
});
/** A probe that never finishes on its own and rejects once the selection is aborted. */
const hangingProbe = (signal: AbortSignal) =>
  new Promise<ProbeReport>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(abortError()));
  });

interface HarnessOptions {
  strategies?: Strategy[];
  prefs?: { enabled: boolean; lastStrategy: string | null };
  timeoutMs?: number;
  inspectReport?: InspectionReport;
}

function harness(options: HarnessOptions = {}) {
  const engine = new FakeEngine();
  const states: ZapretState[] = [];
  const logs: string[] = [];
  const strategies = options.strategies ?? [strategy('a'), strategy('b'), strategy('c')];
  let prefs = options.prefs ?? { enabled: true, lastStrategy: null };
  const deps = {
    inspect: vi.fn(async () => options.inspectReport ?? report()),
    loadPlan: vi.fn(async () => servicePlan()),
    strategies: vi.fn((_report: InspectionReport) => strategies),
    probe: vi.fn<(signal: AbortSignal, plan: ServicePlan) => Promise<ProbeReport>>(async () => probeOk()),
    engine,
    readPreferences: vi.fn(async () => prefs),
    writePreferences: vi.fn(async (value: { enabled: boolean; lastStrategy: string | null }) => {
      prefs = value;
    }),
    onState: vi.fn((state: ZapretState) => {
      states.push(state);
    }),
    log: vi.fn((message: string) => {
      logs.push(message);
    }),
    timeoutMs: options.timeoutMs,
  };
  const orchestrator = new ZapretOrchestrator(deps);
  const phases = (): ZapretPhase[] => {
    const out: ZapretPhase[] = [];
    for (const state of states) if (out.at(-1) !== state.phase) out.push(state.phase);
    return out;
  };
  return { orchestrator, engine, deps, states, logs, phases, prefs: () => prefs };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/* ------------------------------------------------------------------ tests */

describe('ZapretOrchestrator — initialize', () => {
  it('starts in the off phase before initialize', () => {
    const { orchestrator } = harness();
    expect(orchestrator.getState()).toMatchObject({ phase: 'off', enabled: false, strategy: null, progress: null });
  });

  it('stays off without touching the engine when auto-start was disabled last session', async () => {
    const h = harness({ prefs: { enabled: false, lastStrategy: 'b' } });
    const state = await h.orchestrator.initialize();
    expect(state).toMatchObject({ phase: 'off', enabled: false });
    expect(state.report?.status).toBe('ready');
    expect(h.engine.startCalls).toEqual([]);
    expect(h.deps.probe).not.toHaveBeenCalled();
  });

  it('falls back to enabled defaults when preferences cannot be read', async () => {
    const h = harness();
    h.deps.readPreferences.mockRejectedValueOnce(new Error('disk'));
    const state = await h.orchestrator.initialize();
    expect(state.phase).toBe('on');
  });

  it.each(['failed', 'not-found'] as const)('goes to error when the bundle inspection is %s', async (status) => {
    const h = harness({ inspectReport: report({ status }) });
    const state = await h.orchestrator.initialize();
    expect(state).toMatchObject({ phase: 'error', enabled: false });
    expect(state.detail).toContain('Переустановите');
    expect(h.engine.startCalls).toEqual([]);
  });

  it('goes to error when the inspection itself throws', async () => {
    const h = harness();
    h.deps.inspect.mockRejectedValueOnce(new Error('boom'));
    const state = await h.orchestrator.initialize();
    expect(state).toMatchObject({ phase: 'error', report: null });
  });
});

describe('ZapretOrchestrator — enabling', () => {
  it('walks checking → testing → on and settles on the first working strategy', async () => {
    const h = harness();
    const state = await h.orchestrator.initialize();
    expect(h.phases()).toEqual(['checking', 'testing', 'on']);
    expect(state).toMatchObject({
      phase: 'on',
      enabled: true,
      strategy: 'Strategy A',
      progress: null,
      detail: 'Все сервисы доступны.',
    });
    expect(state.results).toHaveLength(1);
    expect(h.engine.startCalls).toEqual(['a']);
    expect(h.engine.stopCalls).toBe(0);
    expect(h.engine.isRunning()).toBe(true);
    expect(h.prefs()).toEqual({ enabled: true, lastStrategy: 'a', generatedStrategy: null });
  });

  it('reports progress for each tried strategy and moves on after an unconfirmed one', async () => {
    const h = harness();
    h.deps.probe.mockResolvedValueOnce(probeFail()).mockResolvedValueOnce(probeOk());
    const state = await h.orchestrator.initialize();
    const testing = h.states.filter((s) => s.phase === 'testing');
    const attempts = [...new Map(testing.map((s) => [s.progress?.current, [s.strategy, s.progress]])).values()];
    expect(attempts).toEqual([
      ['Strategy A', { current: 1, total: 3 }],
      ['Strategy B', { current: 2, total: 3 }],
    ]);
    expect(h.engine.startCalls).toEqual(['a', 'b']);
    expect(h.engine.stopCalls).toBe(1); // the failed strategy A only
    expect(state).toMatchObject({ phase: 'on', strategy: 'Strategy B' });
    expect(h.prefs().lastStrategy).toBe('b');
    expect(h.logs.some((l) => l.includes('Strategy A') && l.includes('не подтверждена'))).toBe(true);
  });

  it('tries the saved lastStrategy first and keeps the others in order', async () => {
    const h = harness({ prefs: { enabled: true, lastStrategy: 'c' } });
    h.deps.probe.mockResolvedValueOnce(probeFail()).mockResolvedValueOnce(probeOk());
    await h.orchestrator.initialize();
    expect(h.engine.startCalls).toEqual(['c', 'a']);
  });

  it('updates lastStrategy when a different strategy wins', async () => {
    const h = harness({ prefs: { enabled: true, lastStrategy: 'c' } });
    h.deps.probe.mockResolvedValueOnce(probeFail()).mockResolvedValueOnce(probeOk());
    await h.orchestrator.initialize();
    expect(h.deps.writePreferences).toHaveBeenLastCalledWith({
      enabled: true,
      lastStrategy: 'a',
      generatedStrategy: null,
    });
  });

  it('ignores an unknown lastStrategy', async () => {
    const h = harness({ prefs: { enabled: true, lastStrategy: 'gone' } });
    await h.orchestrator.initialize();
    expect(h.engine.startCalls).toEqual(['a']);
  });

  it('ends in error with a clear message when every strategy fails', async () => {
    const h = harness();
    h.deps.probe.mockResolvedValue(probeFail());
    const state = await h.orchestrator.initialize();
    expect(state).toMatchObject({
      phase: 'error',
      enabled: false,
      strategy: null,
      progress: null,
      detail: 'Доступность сервисов (Discord, YouTube) не подтверждена ни одной стратегией.',
    });
    expect(h.engine.startCalls).toEqual(['a', 'b', 'c']);
    expect(h.engine.stopCalls).toBe(3);
    expect(h.engine.isRunning()).toBe(false);
    expect(h.deps.writePreferences).not.toHaveBeenCalled();
    expect(h.logs.some((l) => l.includes('Подбор стратегии завершился ошибкой'))).toBe(true);
  });

  it('blames the network when the last probe says we are offline', async () => {
    const h = harness({ strategies: [strategy('a')] });
    h.deps.probe.mockResolvedValue(probeFail({ offline: true }));
    const state = await h.orchestrator.initialize();
    expect(state.phase).toBe('error');
    expect(state.detail).toBe('Сеть недоступна: ни один сервис не подтвердил соединение.');
  });

  it('errors when there are no strategies', async () => {
    const h = harness({ strategies: [] });
    const state = await h.orchestrator.initialize();
    expect(state).toMatchObject({ phase: 'error', detail: 'Для встроенного комплекта нет доступных стратегий.' });
    expect(h.engine.startCalls).toEqual([]);
  });

  it('errors when the bundle has too few lua init arguments', async () => {
    const h = harness({ inspectReport: report({ luaInitArgs: ['--only-one'] }) });
    const state = await h.orchestrator.initialize();
    expect(state).toMatchObject({ phase: 'error', detail: 'Встроенный комплект не прошёл локальную проверку.' });
    expect(h.engine.startCalls).toEqual([]);
  });

  it('logs a strategy start failure with the engine log tail and continues with the next one', async () => {
    const h = harness();
    h.engine.logLines = ['line 1', 'line 2'];
    h.engine.startImpl = async (id) => {
      if (id === 'a') throw new Error('не удалось запустить winws2');
    };
    const state = await h.orchestrator.initialize();
    expect(state).toMatchObject({ phase: 'on', strategy: 'Strategy B' });
    expect(h.engine.startCalls).toEqual(['a', 'b']);
    expect(h.logs.some((l) => l.includes('Strategy A') && l.includes('не удалось запустить winws2'))).toBe(true);
    expect(h.logs.some((l) => l.includes('Последние строки журнала движка') && l.includes('line 2'))).toBe(true);
  });

  it('treats an engine that died right after start as a failed strategy', async () => {
    const h = harness();
    // Simulate the process vanishing right after start() resolved, before the probe.
    const originalStart = h.engine.start.bind(h.engine);
    h.engine.start = async (id, signal) => {
      await originalStart(id, signal);
      if (id === 'a') h.engine.running = false;
    };
    const state = await h.orchestrator.initialize();
    expect(h.logs.some((l) => l.includes('Процесс движка завершился до проверки'))).toBe(true);
    expect(h.deps.probe).toHaveBeenCalledTimes(2); // strategy A never reached the probe; B: screen, then the complete probes
    expect(state).toMatchObject({ phase: 'on', strategy: 'Strategy B' });
  });

  it('does not accept a strategy whose engine exits while it is being probed', async () => {
    const h = harness();
    h.deps.probe.mockImplementationOnce(async () => {
      h.engine.emitExit(1);
      return probeOk();
    });
    const state = await h.orchestrator.initialize();
    expect(h.logs.some((l) => l.includes('процесс движка завершился во время проверки'))).toBe(true);
    expect(h.engine.startCalls).toEqual(['a', 'b']);
    expect(state).toMatchObject({ phase: 'on', strategy: 'Strategy B' });
    // The exit during an active selection must not flip the state to error by itself.
    expect(h.phases()).not.toContain('error');
  });

  it('publishes probe results while testing', async () => {
    const h = harness({ strategies: [strategy('a')] });
    h.deps.probe.mockResolvedValue(probeFail({ results: probeOk().results }));
    await h.orchestrator.initialize();
    expect(h.states.some((s) => s.phase === 'testing' && s.results.length === 1)).toBe(true);
  });

  it('does not restart when already on and running', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    const state = await h.orchestrator.setEnabled(true);
    expect(state.phase).toBe('on');
    expect(h.engine.startCalls).toEqual(['a']);
    expect(h.deps.inspect).toHaveBeenCalledTimes(2); // initialize() inspects twice (diagnostics + selection), nothing more
  });

  it('can be retried after an error', async () => {
    const h = harness({ strategies: [strategy('a')] });
    h.deps.probe.mockResolvedValueOnce(probeFail()).mockResolvedValueOnce(probeOk());
    expect((await h.orchestrator.initialize()).phase).toBe('error');
    expect((await h.orchestrator.setEnabled(true)).phase).toBe('on');
  });

  it('leaves no timers behind after a finished selection', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('ZapretOrchestrator — selection timeout and cancellation', () => {
  it('does not claim the engine stopped when timeout cleanup fails', async () => {
    const h = harness({ timeoutMs: 5000 });
    h.deps.probe.mockImplementation(hangingProbe);
    h.engine.stopImpl = async () => {
      h.engine.running = true;
      throw new Error('kill EPERM');
    };
    const pending = h.orchestrator.initialize();
    await vi.advanceTimersByTimeAsync(5000);
    const state = await pending;
    expect(state.phase).toBe('error');
    expect(state.detail).toContain('winws2.exe');
    expect(state.detail).not.toContain('Движок остановлен');
  });

  it('does not publish on when the process exits while saving the successful selection', async () => {
    const h = harness();
    h.deps.writePreferences.mockImplementationOnce(async () => h.engine.emitExit(1));
    await h.orchestrator.initialize();
    expect(h.engine.startCalls).toEqual(['a', 'b']);
    expect(h.engine.isRunning()).toBe(true);
    expect(h.orchestrator.getState().strategy).toBe('Strategy B');
  });

  it('aborts a hanging selection after timeoutMs and stops the engine', async () => {
    const h = harness({ timeoutMs: 5_000 });
    h.deps.probe.mockImplementation(hangingProbe);
    const pending = h.orchestrator.initialize();
    await flush();
    expect(h.orchestrator.getState().phase).toBe('testing');
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.orchestrator.getState().phase).toBe('testing');
    await vi.advanceTimersByTimeAsync(1);
    const state = await pending;
    expect(state.phase).not.toBe('testing');
    expect(state.enabled).toBe(false);
    expect(h.engine.stopCalls).toBe(1);
    expect(h.engine.isRunning()).toBe(false);
    expect(h.engine.startCalls).toEqual(['a']); // no further strategies after the budget is spent
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports the selection timeout as an error, not as a user cancellation', async () => {
    const h = harness({ timeoutMs: 5_000 });
    h.deps.probe.mockImplementation(hangingProbe);
    const pending = h.orchestrator.initialize();
    await vi.advanceTimersByTimeAsync(5_000);
    const state = await pending;
    expect(state.phase).toBe('error');
    expect(state.enabled).toBe(false);
    expect(state.detail).toContain('Не удалось подобрать стратегию за 5 с');
    expect(h.engine.stopCalls).toBe(1);
    expect(h.engine.isRunning()).toBe(false);
  });

  it('turning protection off during selection aborts it and ends in off', async () => {
    const h = harness();
    let seenSignal: AbortSignal | undefined;
    h.deps.probe.mockImplementation((signal) => {
      seenSignal = signal;
      return hangingProbe(signal);
    });
    const enabling = h.orchestrator.setEnabled(true);
    await flush();
    expect(h.orchestrator.getState().phase).toBe('testing');
    expect(seenSignal?.aborted).toBe(false);

    const disabling = h.orchestrator.setEnabled(false);
    const [enabled, disabled] = await Promise.all([enabling, disabling]);
    expect(seenSignal?.aborted).toBe(true);
    expect(enabled.phase).toBe('off');
    expect(disabled).toMatchObject({ phase: 'off', enabled: false });
    expect(h.engine.startCalls).toEqual(['a']); // the loop did not advance to B
    expect(h.engine.stopCalls).toBe(1);
    expect(h.prefs().enabled).toBe(false);
    expect(h.phases().at(-1)).toBe('off');
    expect(h.phases()).not.toContain('error');
  });

  it('turning protection off and quickly on again during selection ends enabled and persisted', async () => {
    const h = harness();
    let attempts = 0;
    h.deps.probe.mockImplementation((signal) => (attempts++ === 0 ? hangingProbe(signal) : Promise.resolve(probeOk())));
    const first = h.orchestrator.setEnabled(true);
    await flush();
    expect(h.orchestrator.getState().phase).toBe('testing');

    const disabling = h.orchestrator.setEnabled(false);
    const enabling = h.orchestrator.setEnabled(true);
    await Promise.all([first, disabling, enabling]);
    await flush();
    expect(h.orchestrator.getState()).toMatchObject({ phase: 'on', enabled: true });
    expect(h.engine.isRunning()).toBe(true);
    expect(h.prefs().enabled).toBe(true);
    expect(h.deps.writePreferences.mock.calls.some(([value]) => value.enabled === false)).toBe(false);
  });

  it('keeps off when the last request during selection was to disable', async () => {
    const h = harness();
    h.deps.probe.mockImplementation((signal) => hangingProbe(signal));
    const first = h.orchestrator.setEnabled(true);
    await flush();
    const settled = Promise.all([first, h.orchestrator.setEnabled(false), h.orchestrator.setEnabled(true)]);
    const last = h.orchestrator.setEnabled(false);
    await Promise.all([settled, last]);
    await flush();
    expect(h.orchestrator.getState()).toMatchObject({ phase: 'off', enabled: false });
    expect(h.prefs().enabled).toBe(false);
  });

  it('aborts a selection stuck inside engine.start', async () => {
    const h = harness();
    h.engine.startImpl = (_id, signal) =>
      new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(abortError())));
    const enabling = h.orchestrator.setEnabled(true);
    await flush();
    const state = await h.orchestrator.setEnabled(false);
    expect((await enabling).phase).toBe('off');
    expect(state.phase).toBe('off');
    expect(h.engine.startCalls).toEqual(['a']);
  });

  it('close() aborts a running selection, disposes the engine and unsubscribes from exits', async () => {
    const h = harness();
    h.deps.probe.mockImplementation(hangingProbe);
    const enabling = h.orchestrator.setEnabled(true);
    await flush();
    await h.orchestrator.close();
    expect((await enabling).phase).toBe('off');
    expect(h.engine.disposeCalls).toBe(1);
    expect(h.engine.listenerCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('ZapretOrchestrator — engine exits', () => {
  it('goes to error when the engine exits unexpectedly while on', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.engine.emitExit(3);
    expect(h.orchestrator.getState()).toMatchObject({
      phase: 'error',
      enabled: false,
      strategy: null,
      progress: null,
      detail: 'Движок неожиданно завершился. Повторите запуск.',
    });
    expect(h.logs.some((l) => l.includes('код 3') && l.includes('«on»'))).toBe(true);
    expect(h.states.at(-1)?.phase).toBe('error');
  });

  it('can be re-enabled after an unexpected exit', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.engine.emitExit(1);
    const state = await h.orchestrator.setEnabled(true);
    expect(state.phase).toBe('on');
    expect(h.engine.startCalls).toEqual(['a', 'a']);
  });

  it('goes to error on exit in checking when no selection is running', async () => {
    // initialize() publishes "checking" and synchronously continues, so the only way to observe the
    // "checking without a selection" window is from the subscriber callback itself.
    const h = harness({ prefs: { enabled: false, lastStrategy: null } });
    h.deps.onState.mockImplementation((state: ZapretState) => {
      h.states.push(state);
      if (state.phase === 'checking') h.engine.emitExit(null);
    });
    await h.orchestrator.initialize();
    expect(h.states.map((s) => s.phase)).toContain('error');
    expect(h.logs.some((l) => l.includes('код нет') && l.includes('«checking»'))).toBe(true);
  });

  it('ignores exits while stopping and while shutting down', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.engine.exitOnStop = true;
    const state = await h.orchestrator.setEnabled(false);
    expect(state.phase).toBe('off');
    expect(h.phases()).not.toContain('error');
    expect(h.logs.some((l) => l.includes('Движок завершился'))).toBe(false);
  });
});

describe('ZapretOrchestrator — disabling', () => {
  it('goes on → stopping → off and stops the engine exactly once', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    const state = await h.orchestrator.setEnabled(false);
    expect(h.phases()).toEqual(['checking', 'testing', 'on', 'stopping', 'off']);
    expect(state).toMatchObject({ phase: 'off', enabled: false, progress: null, detail: 'Защита выключена.' });
    expect(h.engine.stopCalls).toBe(1);
    expect(h.prefs()).toEqual({ enabled: false, lastStrategy: 'a', generatedStrategy: null });
  });

  it('is a no-op for the engine when already off, but still persists the choice', async () => {
    const h = harness({ prefs: { enabled: false, lastStrategy: 'b' } });
    await h.orchestrator.initialize();
    const before = h.states.length;
    const state = await h.orchestrator.setEnabled(false);
    expect(state.phase).toBe('off');
    expect(h.engine.stopCalls).toBe(0);
    expect(h.states.length).toBe(before);
    expect(h.deps.writePreferences).toHaveBeenCalledWith({
      enabled: false,
      lastStrategy: 'b',
      generatedStrategy: null,
    });
  });

  it('survives a failing preferences write while disabling', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.deps.writePreferences.mockRejectedValueOnce(new Error('read-only'));
    await expect(h.orchestrator.setEnabled(false)).resolves.toMatchObject({ phase: 'off' });
  });

  it('still ends in off and propagates the error when engine.stop rejects', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.engine.stopImpl = async () => {
      throw new Error('stuck process');
    };
    await expect(h.orchestrator.setEnabled(false)).rejects.toThrow('stuck process');
    expect(h.orchestrator.getState().phase).toBe('off');
    // the orchestrator is not wedged in shutting-down mode afterwards
    h.engine.stopImpl = null;
    expect((await h.orchestrator.setEnabled(true)).phase).toBe('on');
  });

  it('disabled state can be re-enabled', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    await h.orchestrator.setEnabled(false);
    const state = await h.orchestrator.setEnabled(true);
    expect(state.phase).toBe('on');
    expect(h.engine.startCalls).toEqual(['a', 'a']);
  });
});

describe('ZapretOrchestrator — serialization', () => {
  it('concurrent setEnabled(true) calls share one selection', async () => {
    const h = harness();
    h.deps.probe.mockImplementation(async () => probeOk());
    const [first, second, third] = await Promise.all([
      h.orchestrator.setEnabled(true),
      h.orchestrator.setEnabled(true),
      h.orchestrator.setEnabled(true),
    ]);
    expect(first.phase).toBe('on');
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(h.deps.inspect).toHaveBeenCalledTimes(1);
    expect(h.engine.startCalls).toEqual(['a']);
  });

  it('initialize() and a concurrent setEnabled(true) do not start two selections', async () => {
    const h = harness();
    const [init, toggle] = await Promise.all([h.orchestrator.initialize(), h.orchestrator.setEnabled(true)]);
    expect(init.phase).toBe('on');
    expect(toggle.phase).toBe('on');
    expect(h.engine.startCalls).toEqual(['a']);
  });

  it('enable followed by an immediate disable finishes in off with the engine stopped', async () => {
    const h = harness();
    const enabling = h.orchestrator.setEnabled(true);
    const disabling = h.orchestrator.setEnabled(false);
    await Promise.all([enabling, disabling]);
    expect(h.orchestrator.getState().phase).toBe('off');
    expect(h.engine.isRunning()).toBe(false);
    expect(h.prefs().enabled).toBe(false);
  });

  it('sequential setEnabled(false) calls stop the engine once', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    await h.orchestrator.setEnabled(false);
    await h.orchestrator.setEnabled(false);
    expect(h.engine.stopCalls).toBe(1);
    expect(h.orchestrator.getState().phase).toBe('off');
  });

  it('concurrent setEnabled(false) calls both end in off', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    const [a, b] = await Promise.all([h.orchestrator.setEnabled(false), h.orchestrator.setEnabled(false)]);
    expect(a.phase).toBe('off');
    expect(b.phase).toBe('off');
  });

  it('concurrent setEnabled(false) calls stop the engine only once', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    await Promise.all([h.orchestrator.setEnabled(false), h.orchestrator.setEnabled(false)]);
    expect(h.engine.stopCalls).toBe(1);
  });

  it('honours an enable request issued while the engine is stopping', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    const disabling = h.orchestrator.setEnabled(false);
    const enabling = h.orchestrator.setEnabled(true);
    await Promise.all([disabling, enabling]);
    expect(h.orchestrator.getState().phase).toBe('on');
    expect(h.engine.startCalls).toEqual(['a', 'a']);
  });

  it('the last request wins: off → on → off ends off without restarting the engine', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    const first = h.orchestrator.setEnabled(false);
    const second = h.orchestrator.setEnabled(true);
    const third = h.orchestrator.setEnabled(false);
    await Promise.all([first, second, third]);
    expect(h.orchestrator.getState().phase).toBe('off');
    expect(h.engine.startCalls).toEqual(['a']);
    expect(h.engine.stopCalls).toBe(1);
  });

  it('persists "off" when the user disables while a restart is stopping the engine', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    const restarting = h.orchestrator.restart();
    const disabling = h.orchestrator.setEnabled(false);
    await Promise.all([restarting, disabling]);
    expect(h.orchestrator.getState().phase).toBe('off');
    expect(h.prefs().enabled).toBe(false);
    expect(h.engine.startCalls).toEqual(['a']);
    expect(h.engine.stopCalls).toBe(1);
  });

  it('a user cancellation during selection stays "off", not an error', async () => {
    const h = harness();
    h.deps.probe.mockImplementation(hangingProbe);
    const enabling = h.orchestrator.setEnabled(true);
    await flush();
    await h.orchestrator.setEnabled(false);
    const state = await enabling;
    expect(state.phase).toBe('off');
    expect(state.detail).toContain('отменён');
  });

  it('keeps a confirmed strategy running even if persisting preferences fails', async () => {
    const h = harness();
    h.deps.writePreferences.mockRejectedValue(new Error('read-only'));
    const state = await h.orchestrator.initialize();
    expect(state.phase).toBe('on');
    expect(h.engine.startCalls).toEqual(['a']);
    expect(h.engine.stopCalls).toBe(0);
    expect(h.deps.log).toHaveBeenCalledWith(expect.stringContaining('read-only'));
  });
});

describe('ZapretOrchestrator — subscribers and state snapshots', () => {
  it('delivers an ordered stream of snapshots that ends with the final state', async () => {
    const h = harness();
    h.deps.probe.mockResolvedValueOnce(probeFail()).mockResolvedValueOnce(probeOk());
    const final = await h.orchestrator.initialize();
    expect(h.phases()).toEqual(['checking', 'testing', 'on']);
    expect(h.states.at(-1)).toEqual(final);
    expect(h.states[0].report?.status).toBe('ready');
  });

  it('hands out copies so callers cannot mutate internal state', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    const snapshot = h.orchestrator.getState();
    snapshot.phase = 'error';
    snapshot.results.length = 0;
    expect(h.orchestrator.getState().phase).toBe('on');
    expect(h.orchestrator.getState().results).toHaveLength(1);
  });

  it('records the exact sequence for a full on → off → on cycle', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    await h.orchestrator.setEnabled(false);
    await h.orchestrator.setEnabled(true);
    expect(h.phases()).toEqual(['checking', 'testing', 'on', 'stopping', 'off', 'checking', 'testing', 'on']);
  });

  it('logs through the injected sink instead of console', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness();
    h.deps.probe.mockResolvedValue(probeFail());
    await h.orchestrator.initialize();
    expect(h.logs.length).toBeGreaterThan(0);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('falls back to console.warn when no log sink is injected', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const engine = new FakeEngine();
    const orchestrator = new ZapretOrchestrator({
      inspect: async () => report(),
      loadPlan: async () => servicePlan(),
      strategies: () => [strategy('a')],
      probe: async () => probeFail(),
      engine,
      readPreferences: async () => ({ enabled: true, lastStrategy: null }),
      writePreferences: async () => undefined,
    });
    await orchestrator.initialize();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[orchestrator]'));
    warn.mockRestore();
  });
});
