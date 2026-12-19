import { DomainSearch } from './domain-search';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allCandidateList, type AutoCandidate } from '../engine/blockcheck';
import type { Strategy } from '../engine/strategies';
import type { GeneratedStrategy, InspectionReport, ProbeReport, ZapretPhase, ZapretState } from '../shared/contracts';
import { buildServicePlan } from '../shared/service-plan';
import { defaultSettings } from '../shared/settings';
import {
  ZapretOrchestrator,
  type EngineController,
  type GeneratedLaunch,
  type StoredPreferences,
} from './orchestrator';

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

class FakeEngine implements EngineController {
  running = false;
  starts: Array<{ id: string; generated: GeneratedLaunch | undefined }> = [];
  stopCalls = 0;
  failStart = false;
  private listeners = new Set<(code: number | null) => void>();
  async start(id: string, _signal: AbortSignal, generated?: GeneratedLaunch): Promise<void> {
    this.starts.push({ id, generated });
    if (this.failStart) throw new Error('engine does not start');
    this.running = true;
  }
  async stop(): Promise<void> {
    this.stopCalls++;
    this.running = false;
  }
  async dispose(): Promise<void> {
    this.running = false;
  }
  isRunning(): boolean {
    return this.running;
  }
  onExit(listener: (code: number | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  get ids(): string[] {
    return this.starts.map((start) => start.id);
  }
}

const builtin = (id: string): Strategy => ({ id, name: `Built-in ${id}`, args: [`--${id}`] });
const report = (): InspectionReport => ({
  installation: { root: '/bundle', winws2Path: '/bundle/winws2.exe', luaFiles: [], source: 'bundled' },
  checks: [],
  status: 'ready',
  luaInitArgs: ['--lua-init=a', '--lua-init=b'],
  checkedAt: '2026-01-01T00:00:00.000Z',
});
const probe = (ok: boolean, overrides: Partial<ProbeReport> = {}): ProbeReport => ({
  ok,
  score: ok ? 100 : 0,
  offline: false,
  summary: ok ? 'Все сервисы доступны.' : 'Discord недоступен.',
  results: [],
  ...overrides,
});

const CANDIDATES = allCandidateList().slice(0, 12);
const NOW = new Date('2026-12-18T10:00:00.000Z');

interface Options {
  domainSearch?: DomainSearch;
  prefs?: StoredPreferences;
  /** Ids of the strategies (built-in or generated) the fake network lets through. */
  working?: string[];
  candidates?: AutoCandidate[] | null;
  autoTimeoutMs?: number;
  timeoutMs?: number;
  probeImpl?: (signal: AbortSignal, id: string) => Promise<ProbeReport>;
}

function harness(options: Options = {}) {
  const engine = new FakeEngine();
  const states: ZapretState[] = [];
  const logs: string[] = [];
  let prefs: StoredPreferences = options.prefs ?? { enabled: true, lastStrategy: null, generatedStrategy: null };
  const working = new Set(options.working ?? []);
  const candidates = options.candidates === undefined ? CANDIDATES : options.candidates;
  const deps = {
    domainSearch: options.domainSearch,
    inspect: vi.fn(async () => report()),
    loadPlan: vi.fn(async () => buildServicePlan(defaultSettings())),
    strategies: vi.fn(() => [builtin('a'), builtin('b')]),
    probe: vi.fn(async (signal: AbortSignal) => {
      const id = engine.ids.at(-1) ?? '';
      if (options.probeImpl) return options.probeImpl(signal, id);
      return probe(working.has(id));
    }),
    engine,
    readPreferences: vi.fn(async () => prefs),
    writePreferences: vi.fn(async (value: StoredPreferences) => {
      prefs = value;
    }),
    onState: vi.fn((state: ZapretState) => {
      states.push(state);
    }),
    log: vi.fn((message: string) => {
      logs.push(message);
    }),
    timeoutMs: options.timeoutMs,
    autoCandidates: candidates ? vi.fn(() => candidates) : undefined,
    autoTimeoutMs: options.autoTimeoutMs,
    autoSettleMs: 0,
    zapretVersion: 'v1.0.4',
    now: () => NOW,
  };
  const orchestrator = new ZapretOrchestrator(deps);
  const phases = (): ZapretPhase[] => {
    const out: ZapretPhase[] = [];
    for (const state of states) if (out.at(-1) !== state.phase) out.push(state.phase);
    return out;
  };
  return { orchestrator, engine, deps, states, logs, phases, prefs: () => prefs };
}

const stored = (candidate: AutoCandidate): GeneratedStrategy => ({
  id: candidate.id,
  name: candidate.name,
  args: [...candidate.args],
  createdAt: '2026-12-01T00:00:00.000Z',
  zapretVersion: 'v1.0.4',
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('automatic search', () => {
  it('does not start while a ready-made strategy works', async () => {
    const h = harness({ working: ['b'] });
    const state = await h.orchestrator.setEnabled(true);
    expect(state).toMatchObject({ phase: 'on', strategy: 'Built-in b', generatedStrategy: null });
    expect(h.engine.ids).toEqual(['a', 'b']);
    expect(h.deps.autoCandidates).not.toHaveBeenCalled();
    expect(h.phases()).not.toContain('generating');
  });

  it('runs after the ready-made strategies and stops at the K-th candidate that works', async () => {
    const h = harness({ working: [CANDIDATES[4].id] });
    const state = await h.orchestrator.setEnabled(true);
    expect(h.engine.ids).toEqual(['a', 'b', ...CANDIDATES.slice(0, 5).map((c) => c.id)]);
    expect(state).toMatchObject({ phase: 'on', enabled: true, strategy: CANDIDATES[4].name, progress: null });
    expect(h.phases()).toEqual(['checking', 'testing', 'generating', 'on']);
    // The engine got the allowlisted arguments of the candidate, nothing else.
    expect(h.engine.starts[6]).toEqual({
      id: CANDIDATES[4].id,
      generated: { name: CANDIDATES[4].name, args: CANDIDATES[4].args },
    });
    expect(h.engine.starts[0].generated).toBeUndefined();
    // Every failed candidate was stopped before the next one started; the working one keeps running.
    expect(h.engine.running).toBe(true);
    expect(h.engine.stopCalls).toBe(6);
  });

  it('reports "variant N of M" while searching', async () => {
    const h = harness({ working: [CANDIDATES[2].id] });
    await h.orchestrator.setEnabled(true);
    const searching = h.states.filter((s) => s.phase === 'generating');
    const distinct = searching.filter((s, i) => i === 0 || s.progress?.current !== searching[i - 1].progress?.current);
    expect(distinct.map((s) => s.progress)).toEqual([
      { current: 1, total: 12 },
      { current: 2, total: 12 },
      { current: 3, total: 12 },
    ]);
    expect(searching[0].strategy).toBe(CANDIDATES[0].name);
    expect(searching[0].detail).toContain('вариант 1 из 12');
  });

  it('saves the found strategy as generatedStrategy with date and zapret2 version', async () => {
    const h = harness({ working: [CANDIDATES[1].id] });
    const state = await h.orchestrator.setEnabled(true);
    const expected = { ...stored(CANDIDATES[1]), createdAt: NOW.toISOString(), lastSuccessAt: NOW.toISOString() };
    expect(h.prefs()).toEqual({ enabled: true, lastStrategy: CANDIDATES[1].id, generatedStrategy: expected });
    expect(state.generatedStrategy).toEqual(expected);
  });

  it('tries the saved generated strategy first on the next start, before the built-in ones', async () => {
    const found = CANDIDATES[3];
    const h = harness({
      prefs: { enabled: true, lastStrategy: 'b', generatedStrategy: stored(found) },
      working: [found.id],
    });
    await h.orchestrator.initialize();
    expect(h.engine.ids).toEqual([found.id]);
    expect(h.orchestrator.getState()).toMatchObject({ phase: 'on', strategy: found.name });
    expect(h.deps.autoCandidates).not.toHaveBeenCalled();
    // The date of the search stays; the time of the last success is renewed.
    expect(h.prefs().generatedStrategy).toMatchObject({
      createdAt: '2026-12-01T00:00:00.000Z',
      lastSuccessAt: NOW.toISOString(),
    });
  });

  it('starts a new search when the saved strategy stopped working, and remembers the new one', async () => {
    const stale = CANDIDATES[3];
    const fresh = CANDIDATES[5];
    const h = harness({
      prefs: {
        enabled: true,
        lastStrategy: null,
        generatedStrategy: { ...stored(stale), lastSuccessAt: '2026-12-02T00:00:00.000Z' },
      },
      working: [fresh.id],
    });
    await h.orchestrator.initialize();
    // Saved first, then the built-in ones, then the search (which does not try the saved chain again).
    expect(h.engine.ids.slice(0, 3)).toEqual([stale.id, 'a', 'b']);
    expect(h.engine.ids.filter((id) => id === stale.id)).toHaveLength(1);
    expect(h.orchestrator.getState()).toMatchObject({ phase: 'on', strategy: fresh.name });
    expect(h.prefs().generatedStrategy).toMatchObject({ id: fresh.id, lastSuccessAt: NOW.toISOString() });
    expect(h.logs.join('\n')).toContain('перестала работать (последний успех: 2026-12-02T00:00:00.000Z)');
  });

  it('tries the generated strategy first when it was the last one that worked', async () => {
    const found = CANDIDATES[3];
    const h = harness({
      prefs: { enabled: true, lastStrategy: found.id, generatedStrategy: stored(found) },
      working: [found.id],
    });
    await h.orchestrator.initialize();
    expect(h.engine.ids).toEqual([found.id]);
  });

  it('falls back to the built-in strategies and does not search again when they work', async () => {
    const found = CANDIDATES[3];
    const h = harness({
      prefs: { enabled: true, lastStrategy: found.id, generatedStrategy: stored(found) },
      working: ['a'],
    });
    await h.orchestrator.initialize();
    expect(h.engine.ids).toEqual([found.id, 'a']);
    expect(h.orchestrator.getState()).toMatchObject({ phase: 'on', strategy: 'Built-in a' });
    expect(h.prefs()).toMatchObject({ lastStrategy: 'a', generatedStrategy: stored(found) });
  });

  it('does not test the saved candidate twice when it fails and the search starts', async () => {
    const found = CANDIDATES[0];
    const h = harness({
      prefs: { enabled: true, lastStrategy: null, generatedStrategy: stored(found) },
      working: [CANDIDATES[2].id],
    });
    await h.orchestrator.initialize();
    expect(h.engine.ids).toEqual([found.id, 'a', 'b', CANDIDATES[1].id, CANDIDATES[2].id]);
    // The new find replaces the saved one.
    expect(h.prefs().generatedStrategy?.id).toBe(CANDIDATES[2].id);
  });

  it('ends with an error and advice when nothing works', async () => {
    const h = harness({ working: [] });
    const state = await h.orchestrator.setEnabled(true);
    expect(state.phase).toBe('error');
    expect(state.detail).toContain('проверено вариантов: 12');
    expect(state.detail).toContain('Что можно сделать');
    expect(h.engine.ids).toHaveLength(2 + 12);
    expect(h.engine.running).toBe(false);
    expect(h.prefs().generatedStrategy).toBeNull();
  });

  it('is off when the host gives no candidates, and the old message stays', async () => {
    const h = harness({ candidates: null });
    const state = await h.orchestrator.setEnabled(true);
    expect(state.phase).toBe('error');
    expect(state.detail).toContain('не подтверждена ни одной стратегией');
    expect(h.engine.ids).toEqual(['a', 'b']);
  });

  it('skips the search when the network is offline', async () => {
    const h = harness({ probeImpl: async () => probe(false, { offline: true }) });
    const state = await h.orchestrator.setEnabled(true);
    expect(state.detail).toBe('Сеть недоступна: ни один сервис не подтвердил соединение.');
    expect(h.engine.ids).toEqual(['a', 'b']);
  });

  it('skips the search when the engine cannot start at all', async () => {
    const h = harness({});
    h.engine.failStart = true;
    const state = await h.orchestrator.setEnabled(true);
    expect(state.phase).toBe('error');
    expect(h.engine.ids).toEqual(['a', 'b']);
    expect(h.deps.autoCandidates).not.toHaveBeenCalled();
  });

  it('keeps going when one candidate cannot start', async () => {
    const h = harness({ working: [CANDIDATES[1].id] });
    const original = h.engine.start.bind(h.engine);
    h.engine.start = async (id, signal, generated) => {
      if (id === CANDIDATES[0].id) {
        h.engine.starts.push({ id, generated });
        throw new Error('winws2 rejected the arguments');
      }
      return original(id, signal, generated);
    };
    const state = await h.orchestrator.setEnabled(true);
    expect(state).toMatchObject({ phase: 'on', strategy: CANDIDATES[1].name });
    expect(h.logs.some((line) => line.includes('winws2 rejected the arguments'))).toBe(true);
  });

  it('can be cancelled during the search: engine stopped, nothing saved', async () => {
    const h = harness({
      probeImpl: (signal, id) =>
        id === CANDIDATES[2].id
          ? new Promise<ProbeReport>((_resolve, reject) => signal.addEventListener('abort', () => reject(abortError())))
          : Promise.resolve(probe(false)),
    });
    const running = h.orchestrator.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.orchestrator.getState().phase).toBe('generating');
    expect(h.orchestrator.getState().progress).toEqual({ current: 3, total: 12 });
    const off = await h.orchestrator.setEnabled(false);
    await running;
    expect(off.phase).toBe('off');
    expect(h.engine.running).toBe(false);
    expect(h.engine.ids).toHaveLength(2 + 3);
    expect(h.prefs().generatedStrategy ?? null).toBeNull();
  });

  it('stops by its own timeout and says so', async () => {
    const hang = (signal: AbortSignal) =>
      new Promise<ProbeReport>((_resolve, reject) => signal.addEventListener('abort', () => reject(abortError())));
    const h = harness({
      autoTimeoutMs: 120_000,
      probeImpl: (signal, id) => (id.startsWith('auto-') ? hang(signal) : Promise.resolve(probe(false))),
    });
    const running = h.orchestrator.setEnabled(true);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(h.orchestrator.getState().phase).toBe('generating');
    await vi.advanceTimersByTimeAsync(2_000);
    const state = await running;
    expect(state.phase).toBe('error');
    expect(state.detail).toContain('Автоподбор не уложился в 2 мин');
    expect(state.detail).toContain('проверено 1 из 12');
    expect(state.detail).toContain('Что можно сделать');
    expect(h.engine.running).toBe(false);
  });

  it('does not charge the ready-made phase budget to the search', async () => {
    const h = harness({
      timeoutMs: 10_000,
      autoTimeoutMs: 600_000,
      probeImpl: async () => {
        await new Promise((resolve) => setTimeout(resolve, 4_000));
        return probe(false);
      },
    });
    const running = h.orchestrator.setEnabled(true);
    // 2 ready-made strategies take 8 s of the 10 s budget; the search then gets its own clock.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.orchestrator.getState().phase).toBe('generating');
    await vi.advanceTimersByTimeAsync(100_000);
    const state = await running;
    // 12 candidates x 4 s outlast the 10 s of the first phase, yet only the candidates ran out.
    expect(state.detail).toContain('проверено вариантов: 12');
  });
});

describe('resetGeneratedStrategy', () => {
  it('forgets the strategy, clears lastStrategy when it pointed at it, and saves', async () => {
    const found = CANDIDATES[3];
    const h = harness({
      prefs: { enabled: false, lastStrategy: found.id, generatedStrategy: stored(found) },
    });
    await h.orchestrator.initialize();
    expect(h.orchestrator.getState().generatedStrategy?.id).toBe(found.id);
    const state = await h.orchestrator.resetGeneratedStrategy();
    expect(state.generatedStrategy).toBeNull();
    expect(h.prefs()).toEqual({ enabled: false, lastStrategy: null, generatedStrategy: null });
    expect(h.engine.ids).toEqual([]);
  });

  it('keeps a built-in lastStrategy', async () => {
    const h = harness({
      prefs: { enabled: false, lastStrategy: 'b', generatedStrategy: stored(CANDIDATES[0]) },
    });
    await h.orchestrator.initialize();
    await h.orchestrator.resetGeneratedStrategy();
    expect(h.prefs()).toEqual({ enabled: false, lastStrategy: 'b', generatedStrategy: null });
  });

  it('restarts the selection when the strategy is the one in use', async () => {
    const found = CANDIDATES[0];
    const h = harness({
      prefs: { enabled: true, lastStrategy: found.id, generatedStrategy: stored(found) },
      working: [found.id, 'b'],
    });
    await h.orchestrator.initialize();
    expect(h.orchestrator.getState().strategy).toBe(found.name);
    // After the reset the generated strategy is gone: the selection ends on a ready-made one.
    const state = await h.orchestrator.resetGeneratedStrategy();
    expect(state).toMatchObject({ phase: 'on', strategy: 'Built-in b', generatedStrategy: null });
    expect(h.engine.ids.filter((id) => id === found.id)).toHaveLength(1);
  });

  it('does nothing when there is nothing to reset', async () => {
    const h = harness({ prefs: { enabled: false, lastStrategy: null, generatedStrategy: null } });
    await h.orchestrator.initialize();
    h.deps.writePreferences.mockClear();
    await h.orchestrator.resetGeneratedStrategy();
    expect(h.deps.writePreferences).not.toHaveBeenCalled();
  });
});

describe('journal of the selection', () => {
  it('writes one line per candidate with its arguments, the baseline without the engine and the verdict', async () => {
    const h = harness({ working: [CANDIDATES[1].id] });
    await h.orchestrator.setEnabled(true);
    const lines = h.logs.join('\n');
    expect(lines).toContain('Проверка без обхода (движок остановлен)');
    expect(lines).toContain(`[1 из 12] «${CANDIDATES[0].name}» | аргументы: ${CANDIDATES[0].args.join(' ')}`);
    expect(lines).toMatch(/\[2 из 12\].*итог: ПОДОШЛА/);
    expect(lines).toMatch(/\[1 из 2\] «Built-in a».*итог: не подошла/);
  });
});

describe('speed of the search', () => {
  const control = {
    serviceId: 'control',
    service: 'Контроль',
    decisive: false,
    target: 'www.google.com',
    protocol: 'HTTP/1.1',
    ok: true,
    latencyMs: 300,
    detail: '',
  };

  it('checks all services for presets and uses fail-fast probes for generated candidates; a timeout that fits the network applies to the candidates', async () => {
    const h = harness({
      working: [CANDIDATES[1].id],
      probeImpl: async (_signal, id) => probe(id === CANDIDATES[1].id, { results: [control] }),
    });
    await h.orchestrator.setEnabled(true);
    const calls = h.deps.probe.mock.calls as unknown as Array<[AbortSignal, unknown, string | undefined, unknown]>;
    // The first strategy measures the network for the rest.
    expect(calls.slice(0, 2).map((call) => [call[2], call[3]])).toEqual([
      ['web', { failFast: false, timeoutMs: 3000, includeControls: true }],
      ['web', { failFast: false, timeoutMs: 2000 }],
    ]);
    expect(calls[2][3]).toEqual({ failFast: false, includeControls: true });
    // candidates: the screen is quick and fail-fast (control answered in 300 ms: 5 × 300 + 500 = 2000 ms)
    const screens = calls
      .slice(3)
      .filter((call) => (call[3] as { timeoutMs?: number } | undefined)?.timeoutMs === 2000);
    expect(screens).toHaveLength(2);
    for (const call of screens) expect(call[3]).toEqual({ failFast: true, timeoutMs: 2000 });
    expect(h.logs.join('\n')).toContain('Таймаут быстрой проверки кандидата: 2000 мс');
  });

  it('keeps searching when the last built-in strategy failed to start (the earlier probe report decides)', async () => {
    const h = harness({ working: [CANDIDATES[0].id] });
    let calls = 0;
    const start = h.engine.start.bind(h.engine);
    h.engine.start = async (id, signal, generated) => {
      if (++calls === 2) throw new Error('engine does not start');
      return start(id, signal, generated);
    };
    const state = await h.orchestrator.setEnabled(true);
    expect(state.phase).toBe('on');
    expect(state.strategy).toBe(CANDIDATES[0].name);
  });
});

describe('domain selection before the legacy search', () => {
  function session() {
    const saved = new Map<string, number>();
    const trials: Map<string, number>[] = [];
    const search = new DomainSearch({
      current: (host) => saved.get(host),
      confirm: (host, n) => {
        saved.set(host, n);
      },
      forget: (host) => {
        saved.delete(host);
      },
      observe: vi.fn(),
      seedArgs: (choices) => {
        trials.push(new Map(choices));
        return [];
      },
    });
    return { saved, search, trials };
  }
  function reportFor(discord: boolean, youtube: boolean) {
    return probe(discord && youtube, {
      results: ['discord.com', 'www.youtube.com'].map((target, index) => ({
        target,
        serviceId: index ? 'youtube' : 'discord',
        service: index ? 'YouTube' : 'Discord',
        protocol: 'HTTPS',
        ok: index ? youtube : discord,
        latencyMs: null,
        decisive: true,
        detail: '',
      })),
    });
  }

  it('pins the successful host while trying a different strategy for the other, then restores both', async () => {
    const { saved, search, trials } = session();
    saved.set('discord.com', 4);
    const h = harness({
      domainSearch: search,
      probeImpl: async () => {
        search.seedArgs();
        return reportFor(true, trials.length > 1);
      },
    });
    const result = await h.orchestrator.setEnabled(true);
    expect(result.phase).toBe('on');
    expect(h.engine.ids).toEqual(['domain-auto', 'domain-auto']);
    expect(h.engine.isRunning()).toBe(true);
    expect(trials.map((t) => [...t.values()])).toEqual([
      [4, 1],
      [4, 2],
      [4, 2],
    ]);
    expect(result.results.map((r) => r.domainStrategy)).toEqual(['general', 'ALT11']);
    const second = harness({
      domainSearch: search,
      probeImpl: async () => {
        search.seedArgs();
        return reportFor(true, true);
      },
    });
    await second.orchestrator.setEnabled(true);
    expect(second.engine.ids).toEqual(['domain-auto']);
    expect([...trials.at(-1)!.values()]).toEqual([4, 2]);
  });

  it('keeps saved choices when the network goes offline', async () => {
    const { saved, search } = session();
    saved.set('discord.com', 4);
    const h = harness({
      domainSearch: search,
      probeImpl: async () => ({ ...reportFor(false, false), offline: true }),
    });
    await h.orchestrator.setEnabled(true);
    expect(saved.get('discord.com')).toBe(4);
  });

  it('falls back to preset2, then the original search after six failed rounds', async () => {
    const { search, saved } = session();
    saved.set('discord.com', 6);
    const h = harness({
      domainSearch: search,
      probeImpl: async (_, id) => (id === 'domain-auto' ? reportFor(false, true) : probe(id === 'a')),
    });
    await h.orchestrator.setEnabled(true);
    expect(h.engine.ids).toEqual([...Array(6).fill('domain-auto'), 'preset2', 'a']);
    expect(saved.has('discord.com')).toBe(false);
    expect(saved.get('www.youtube.com')).toBe(1);
  });

  it('stops at the fixed preset if adaptive startup fails', async () => {
    const h = harness({ domainSearch: session().search, working: ['preset2'] });
    await h.orchestrator.setEnabled(true);
    expect(h.engine.ids).toEqual(['domain-auto', 'preset2']);
  });
});
