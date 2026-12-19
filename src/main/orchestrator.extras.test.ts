import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allCandidateList, composeStrategy, type AutoCandidate, type CandidateProtocol } from '../engine/blockcheck';
import type { ExtraProbeOutcome, ExtraProtocol } from '../diagnostics/extra-probes';
import type { Strategy } from '../engine/strategies';
import type { AutoSearchMode, InspectionReport, ProbeReport, ZapretState } from '../shared/contracts';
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
  async start(id: string, _signal: AbortSignal, generated?: GeneratedLaunch): Promise<void> {
    this.starts.push({ id, generated });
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
  onExit(): () => void {
    return () => undefined;
  }
  get last(): GeneratedLaunch | undefined {
    return this.starts.at(-1)?.generated;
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
const probe = (ok: boolean): ProbeReport => ({
  ok,
  score: ok ? 100 : 0,
  offline: false,
  summary: 'summary',
  results: [],
});
const outcome = (ok: boolean, applicable = true): ExtraProbeOutcome => ({
  applicable,
  ok,
  detail: ok ? 'ok' : 'blocked',
});

const TLS = allCandidateList('tls').slice(0, 6);
const HTTP = allCandidateList('http').slice(0, 5);
const QUIC = allCandidateList('quic').slice(0, 4);
const NOW = new Date('2026-12-18T10:00:00.000Z');

interface Options {
  /** The TLS candidate that works. */
  tlsWorks?: AutoCandidate;
  /** Candidate (by protocol) that makes the extra probe pass; the baseline fails when it is set. */
  httpWorks?: AutoCandidate | 'baseline' | null;
  quicWorks?: AutoCandidate | 'baseline' | null;
  /** Extra probe override (receives the launch the engine runs now). */
  extra?: (
    protocol: ExtraProtocol,
    signal: AbortSignal,
    launch: GeneratedLaunch | undefined,
  ) => Promise<ExtraProbeOutcome>;
  mode?: AutoSearchMode;
  autoExtraTimeoutMs?: number;
  withExtraProbe?: boolean;
  /** The TLS candidate passes the quick screen but not the complete set of probes. */
  fullFails?: boolean;
  prefs?: StoredPreferences;
  /** Ids of strategies the TLS probe lets through. */
  working?: string[];
}

function harness(options: Options = {}) {
  const engine = new FakeEngine();
  const states: ZapretState[] = [];
  const logs: string[] = [];
  let prefs: StoredPreferences = options.prefs ?? { enabled: true, lastStrategy: null, generatedStrategy: null };
  const tlsWorks = options.tlsWorks ?? TLS[1];
  const settings = defaultSettings();
  settings.autoSearch = options.mode ?? 'fast';
  const candidatesFor = vi.fn((protocol: CandidateProtocol, _mode: AutoSearchMode) =>
    protocol === 'tls' ? TLS : protocol === 'http' ? HTTP : QUIC,
  );
  const decide = (protocol: ExtraProtocol, works: AutoCandidate | 'baseline' | null | undefined): boolean => {
    const launch = engine.last;
    if (works === undefined || works === 'baseline') return true;
    if (works === null) return false;
    const chain = protocol === 'http' ? launch?.httpArgs : launch?.quicArgs;
    return JSON.stringify(chain) === JSON.stringify(works.args);
  };
  const probeExtra = vi.fn(async (protocol: ExtraProtocol, signal: AbortSignal) => {
    if (options.extra) return options.extra(protocol, signal, engine.last);
    return outcome(decide(protocol, protocol === 'http' ? options.httpWorks : options.quicWorks));
  });
  const deps = {
    inspect: vi.fn(async () => report()),
    loadPlan: vi.fn(async () => buildServicePlan(settings)),
    strategies: vi.fn(() => [builtin('a'), builtin('b')]),
    probe: vi.fn(async (_signal: AbortSignal, _plan: unknown, mode?: 'full' | 'web') => {
      const id = engine.starts.at(-1)?.id ?? '';
      if (options.fullFails && mode !== 'web' && id === tlsWorks.id) return probe(false);
      return probe(id === tlsWorks.id || (options.working ?? []).includes(id));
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
    autoCandidates: candidatesFor,
    ...(options.withExtraProbe === false ? {} : { probeExtra }),
    autoExtraTimeoutMs: options.autoExtraTimeoutMs,
    autoSettleMs: 0,
    zapretVersion: 'v1.0.4',
    now: () => NOW,
  };
  const orchestrator = new ZapretOrchestrator(deps);
  return { orchestrator, engine, deps, states, logs, probeExtra, candidatesFor, prefs: () => prefs };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('automatic search: HTTP and QUIC stages', () => {
  it('does nothing extra when HTTP and QUIC already pass: a TLS-only strategy, unchanged id', async () => {
    const h = harness();
    const state = await h.orchestrator.setEnabled(true);
    expect(state).toMatchObject({ phase: 'on', strategy: TLS[1].name });
    expect(h.prefs().generatedStrategy).toEqual({
      id: TLS[1].id,
      name: TLS[1].name,
      args: TLS[1].args,
      createdAt: NOW.toISOString(),
      lastSuccessAt: NOW.toISOString(),
      zapretVersion: 'v1.0.4',
    });
    expect(h.prefs().lastStrategy).toBe(TLS[1].id);
    // a, b, two TLS candidates; no restart of the engine for the extra stages.
    expect(h.engine.starts.map((start) => start.id)).toEqual(['a', 'b', TLS[0].id, TLS[1].id]);
    expect(h.engine.running).toBe(true);
    expect(h.probeExtra.mock.calls.map((call) => call[0])).toEqual(['http', 'quic']);
  });

  it('asks for candidates of each protocol with the mode of the settings', async () => {
    const h = harness({ mode: 'full' });
    await h.orchestrator.setEnabled(true);
    expect(h.candidatesFor.mock.calls).toEqual([
      ['tls', 'full'],
      ['http', 'full'],
      ['quic', 'full'],
    ]);
  });

  it('adds the first HTTP candidate that passes; the engine runs the composed strategy', async () => {
    const h = harness({ httpWorks: HTTP[2] });
    const state = await h.orchestrator.setEnabled(true);
    const composed = composeStrategy({ tls: TLS[1], http: HTTP[2], quic: null });
    expect(state).toMatchObject({ phase: 'on', strategy: composed.name });
    expect(state.generatedStrategy).toEqual({
      id: composed.id,
      name: composed.name,
      args: TLS[1].args,
      httpArgs: HTTP[2].args,
      createdAt: NOW.toISOString(),
      lastSuccessAt: NOW.toISOString(),
      zapretVersion: 'v1.0.4',
    });
    expect(h.prefs().lastStrategy).toBe(composed.id);
    // The trial of HTTP candidates 0, 1 and 2 restarted the engine each time, on top of the found TLS chain.
    const trials = h.engine.starts.slice(4);
    expect(trials.map((start) => start.generated?.httpArgs)).toEqual([HTTP[0].args, HTTP[1].args, HTTP[2].args]);
    expect(trials.every((start) => JSON.stringify(start.generated?.args) === JSON.stringify(TLS[1].args))).toBe(true);
    expect(h.engine.last?.httpArgs).toEqual(HTTP[2].args);
    expect(h.engine.running).toBe(true);
  });

  it('shows the stage and the variant number while searching', async () => {
    const h = harness({ httpWorks: HTTP[1] });
    await h.orchestrator.setEnabled(true);
    const stage = h.states.filter((s) => s.phase === 'generating' && s.detail.includes('HTTP'));
    expect(stage.map((s) => s.progress)).toEqual([
      { current: 1, total: 5 },
      { current: 2, total: 5 },
    ]);
    expect(stage[0].strategy).toBe(HTTP[0].name);
    expect(stage[0].detail).toContain('Обход HTTP: вариант 1 из 5');
  });

  it('handles HTTP and QUIC in turn and keeps both chains', async () => {
    const h = harness({ httpWorks: HTTP[0], quicWorks: QUIC[1] });
    const state = await h.orchestrator.setEnabled(true);
    const composed = composeStrategy({ tls: TLS[1], http: HTTP[0], quic: QUIC[1] });
    expect(state.generatedStrategy).toMatchObject({
      id: composed.id,
      args: TLS[1].args,
      httpArgs: HTTP[0].args,
      quicArgs: QUIC[1].args,
    });
    expect(h.engine.last).toMatchObject({ args: TLS[1].args, httpArgs: HTTP[0].args, quicArgs: QUIC[1].args });
  });

  it('keeps the TLS-only strategy, restarts it and does not fail when no HTTP candidate works', async () => {
    const h = harness({ httpWorks: null });
    const state = await h.orchestrator.setEnabled(true);
    expect(state).toMatchObject({ phase: 'on', strategy: TLS[1].name });
    expect(state.generatedStrategy?.id).toBe(TLS[1].id);
    expect(state.generatedStrategy).not.toHaveProperty('httpArgs');
    // All 5 HTTP candidates were tried, then the engine was put back to the TLS-only strategy.
    const trials = h.engine.starts.slice(4);
    expect(trials).toHaveLength(5 + 1);
    expect(h.engine.last).toMatchObject({ args: TLS[1].args, httpArgs: null, quicArgs: null });
    expect(h.engine.running).toBe(true);
    expect(h.logs.some((line) => line.includes('HTTP: ничего не подошло'))).toBe(true);
  });

  it('asks again before searching: one lost probe is not a block', async () => {
    let calls = 0;
    const h = harness({
      extra: async (protocol) => (protocol === 'http' ? outcome(++calls > 1) : outcome(true)),
    });
    const state = await h.orchestrator.setEnabled(true);
    expect(state.generatedStrategy?.id).toBe(TLS[1].id);
    expect(h.engine.starts).toHaveLength(4); // no trials
  });

  it('skips a stage that is not applicable (no matching service)', async () => {
    const h = harness({ extra: async (protocol) => outcome(false, protocol !== 'quic') });
    // HTTP is applicable and always fails; QUIC is not applicable and must not be searched.
    const state = await h.orchestrator.setEnabled(true);
    expect(state.phase).toBe('on');
    const quicTrials = h.engine.starts.filter((start) => start.generated?.quicArgs);
    expect(quicTrials).toHaveLength(0);
  });

  it('stops a stage when its time budget runs out and keeps what it has', async () => {
    const h = harness({
      autoExtraTimeoutMs: 10_000,
      extra: async (protocol) => {
        if (protocol === 'quic') return outcome(true);
        await new Promise((resolve) => setTimeout(resolve, 4_000));
        return outcome(false);
      },
    });
    const running = h.orchestrator.setEnabled(true);
    await vi.advanceTimersByTimeAsync(200_000);
    const state = await running;
    expect(state).toMatchObject({ phase: 'on', strategy: TLS[1].name });
    // 4 s per probe: two baseline probes (8 s), then at most one more trial before the 10 s deadline.
    const trials = h.engine.starts.slice(4).filter((start) => start.generated?.httpArgs);
    expect(trials.length).toBeLessThan(HTTP.length);
    expect(h.logs.some((line) => line.includes('время этапа вышло'))).toBe(true);
  });

  it('is not run without an extra probe: the search ends at the first TLS candidate that works', async () => {
    const h = harness({ withExtraProbe: false, httpWorks: null });
    const state = await h.orchestrator.setEnabled(true);
    expect(state.generatedStrategy?.id).toBe(TLS[1].id);
    expect(h.engine.starts).toHaveLength(4);
    expect(h.candidatesFor.mock.calls.map((call) => call[0])).toEqual(['tls']);
  });

  it('is not run for a ready-made strategy', async () => {
    const h = harness({ working: ['b'], tlsWorks: TLS[5] });
    const state = await h.orchestrator.setEnabled(true);
    expect(state).toMatchObject({ phase: 'on', strategy: 'Built-in b', generatedStrategy: null });
    expect(h.probeExtra).not.toHaveBeenCalled();
  });

  it('can be cancelled during a stage: the engine is stopped and nothing is saved', async () => {
    const h = harness({
      extra: (_protocol, signal) =>
        new Promise<ExtraProbeOutcome>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(abortError())),
        ),
    });
    const running = h.orchestrator.setEnabled(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.orchestrator.getState().phase).toBe('generating');
    const off = await h.orchestrator.setEnabled(false);
    await running;
    expect(off.phase).toBe('off');
    expect(h.engine.running).toBe(false);
    expect(h.prefs().generatedStrategy ?? null).toBeNull();
    expect(h.prefs().lastStrategy).toBeNull();
  });

  it('keeps the search moving when the engine does not start for an HTTP candidate', async () => {
    const h = harness({ httpWorks: HTTP[1] });
    const original = h.engine.start.bind(h.engine);
    h.engine.start = async (id, signal, generated) => {
      if (generated?.httpArgs && JSON.stringify(generated.httpArgs) === JSON.stringify(HTTP[0].args)) {
        h.engine.starts.push({ id, generated });
        throw new Error('bad arguments');
      }
      return original(id, signal, generated);
    };
    const state = await h.orchestrator.setEnabled(true);
    expect(state.generatedStrategy?.httpArgs).toEqual(HTTP[1].args);
    expect(h.logs.some((line) => line.includes('bad arguments'))).toBe(true);
  });
});

describe('a saved composed strategy', () => {
  const composed = composeStrategy({ tls: TLS[1], http: HTTP[2], quic: QUIC[1] });
  const saved = {
    id: composed.id,
    name: composed.name,
    args: [...TLS[1].args],
    httpArgs: [...HTTP[2].args],
    quicArgs: [...QUIC[1].args],
    createdAt: '2026-12-01T00:00:00.000Z',
    zapretVersion: 'v1.0.4',
  };

  it('is tried at the next start with all its chains and is not searched again', async () => {
    const h = harness({
      prefs: { enabled: true, lastStrategy: composed.id, generatedStrategy: saved },
      working: [composed.id],
    });
    await h.orchestrator.initialize();
    expect(h.engine.starts).toEqual([
      {
        id: composed.id,
        generated: { name: composed.name, args: TLS[1].args, httpArgs: HTTP[2].args, quicArgs: QUIC[1].args },
      },
    ]);
    expect(h.orchestrator.getState()).toMatchObject({ phase: 'on', strategy: composed.name });
    expect(h.probeExtra).not.toHaveBeenCalled();
    expect(h.prefs().generatedStrategy).toEqual({ ...saved, lastSuccessAt: NOW.toISOString() });
  });

  it('does not try its TLS chain a second time when it fails and the search starts', async () => {
    const h = harness({
      prefs: { enabled: true, lastStrategy: null, generatedStrategy: saved },
      tlsWorks: TLS[3],
    });
    await h.orchestrator.initialize();
    const ids = h.engine.starts.map((start) => start.id);
    expect(ids).toEqual([composed.id, 'a', 'b', TLS[0].id, TLS[2].id, TLS[3].id]);
    expect(ids).not.toContain(TLS[1].id);
  });
});

describe('automatic search: screening of candidates', () => {
  it('screens candidates with the decisive pages only and confirms the winner with the complete probes', async () => {
    const h = harness();
    await h.orchestrator.setEnabled(true);
    // a, b (complete probes), the baseline without the engine, TLS[0] (screen fails), TLS[1] (screen passes, then the complete probes).
    expect(h.deps.probe.mock.calls.map((call) => call[2])).toEqual([
      undefined,
      undefined,
      'web',
      'web',
      'web',
      undefined,
    ]);
  });

  it('rejects a candidate that passes the screen but not the complete probes, and goes on', async () => {
    const h = harness({ fullFails: true, working: [TLS[3].id] });
    const state = await h.orchestrator.setEnabled(true);
    expect(state.generatedStrategy?.id).toBe(TLS[3].id);
    expect(h.engine.starts.map((start) => start.id)).toEqual(['a', 'b', TLS[0].id, TLS[1].id, TLS[2].id, TLS[3].id]);
  });
});
