import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allCandidateList, composeStrategy, type AutoCandidate, type CandidateProtocol } from '../engine/blockcheck';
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
const TLS = allCandidateList('tls').slice(0, 6);
const HTTP = allCandidateList('http').slice(0, 5);
const QUIC = allCandidateList('quic').slice(0, 4);
const NOW = new Date('2026-12-18T10:00:00.000Z');

interface Options {
  /** The TLS candidate that works. */
  tlsWorks?: AutoCandidate;
  mode?: AutoSearchMode;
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
    autoSettleMs: 0,
    zapretVersion: 'v1.0.4',
    now: () => NOW,
  };
  const orchestrator = new ZapretOrchestrator(deps);
  return { orchestrator, engine, deps, states, logs, candidatesFor, prefs: () => prefs };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('automatic search: first confirmed strategy', () => {
  it.each(['fast', 'full'] as const)(
    'keeps the first working engine and saves its strategy in %s mode',
    async (mode) => {
      const h = harness({ mode, working: [TLS[2].id] });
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
      expect(h.candidatesFor.mock.calls).toEqual([['tls', mode]]);
    },
  );

  it('is not run for a ready-made strategy', async () => {
    const h = harness({ working: ['b'], tlsWorks: TLS[5] });
    const state = await h.orchestrator.setEnabled(true);
    expect(state).toMatchObject({ phase: 'on', strategy: 'Built-in b', generatedStrategy: null });
    expect(h.candidatesFor).not.toHaveBeenCalled();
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
    expect(h.candidatesFor).not.toHaveBeenCalled();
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
    // a, b (screens that fail), the baseline without the engine, TLS[0] (screen fails), TLS[1] (screen passes, then the complete probes).
    expect(h.deps.probe.mock.calls.map((call) => call[2])).toEqual(['web', 'web', 'web', 'web', 'web', undefined]);
  });

  it('rejects a candidate that passes the screen but not the complete probes, and goes on', async () => {
    const h = harness({ fullFails: true, working: [TLS[3].id] });
    const state = await h.orchestrator.setEnabled(true);
    expect(state.generatedStrategy?.id).toBe(TLS[3].id);
    expect(h.engine.starts.map((start) => start.id)).toEqual(['a', 'b', TLS[0].id, TLS[1].id, TLS[2].id, TLS[3].id]);
  });
});
