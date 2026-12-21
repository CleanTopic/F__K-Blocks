import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InspectionReport, ProbeReport, ZapretState } from '../shared/contracts';
import { buildServicePlan, type ServicePlan } from '../shared/service-plan';
import { defaultSettings } from '../shared/settings';
import { ZapretOrchestrator, type EngineController } from './orchestrator';

class FakeEngine implements EngineController {
  running = false;
  starts = 0;
  stops = 0;
  private listeners = new Set<(code: number | null) => void>();
  async start() {
    this.starts++;
    this.running = true;
  }
  stopFails = false;
  async stop() {
    this.stops++;
    if (this.stopFails) throw new Error('Не удалось остановить процесс движка.');
    this.running = false;
  }
  async dispose() {
    this.running = false;
  }
  isRunning = () => this.running;
  onExit(listener: (code: number | null) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  crash() {
    this.running = false;
    for (const listener of this.listeners) listener(1);
  }
}

const inspection: InspectionReport = {
  installation: { root: '/b', winws2Path: '/b/winws2.exe', luaFiles: [], source: 'bundled' },
  checks: [],
  status: 'ready',
  luaInitArgs: ['--lua-init=a', '--lua-init=b'],
  checkedAt: '2026-01-01T00:00:00.000Z',
};
const report = (ok: boolean, offline = false): ProbeReport => ({
  ok,
  score: ok ? 1 : 0,
  offline,
  summary: ok ? 'Все сервисы доступны.' : offline ? 'Сеть недоступна.' : 'Discord недоступен.',
  results: [],
});

function harness() {
  const engine = new FakeEngine();
  const states: ZapretState[] = [];
  const logs: string[] = [];
  const answers: ProbeReport[] = [];
  let fallback = report(true);
  const probe = vi.fn(async (): Promise<ProbeReport> => answers.shift() ?? fallback);
  const orchestrator = new ZapretOrchestrator({
    inspect: async () => inspection,
    loadPlan: async (): Promise<ServicePlan> => buildServicePlan(defaultSettings()),
    strategies: () => [{ id: 'a', name: 'Strategy A', args: [] }],
    probe,
    engine,
    readPreferences: async () => ({ enabled: true, lastStrategy: null }),
    writePreferences: async () => undefined,
    onState: (state) => states.push(state),
    log: (message) => logs.push(message),
    autoSettleMs: 0,
  });
  return {
    orchestrator,
    engine,
    probe,
    logs,
    /** Answers of the next probes, then `always`. */
    answer: (list: ProbeReport[], always = fallback) => {
      answers.push(...list);
      fallback = always;
    },
    phase: () => orchestrator.getState().phase,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('ZapretOrchestrator.recheck', () => {
  it('starts the engine again after it died during sleep', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.engine.crash();
    expect(h.phase()).toBe('error');
    await h.orchestrator.recheck('пробуждение', false);
    expect(h.phase()).toBe('on');
    expect(h.engine.starts).toBe(2);
  });

  it('retries a selection that failed for lack of internet when the network returns', async () => {
    const h = harness();
    h.answer([], report(false, true));
    await h.orchestrator.initialize();
    expect(h.phase()).toBe('error');
    h.answer([], report(true));
    await h.orchestrator.recheck('смена сети', true);
    expect(h.phase()).toBe('on');
  });

  it('does not repeat a failed search on wake-up, only when the network really changed', async () => {
    const h = harness();
    h.answer([], report(false));
    await h.orchestrator.initialize();
    expect(h.phase()).toBe('error');
    const starts = h.engine.starts;
    await h.orchestrator.recheck('пробуждение', false);
    expect(h.engine.starts).toBe(starts);
    await h.orchestrator.recheck('смена сети', true);
    expect(h.engine.starts).toBeGreaterThan(starts);
  });

  it('respects a switched-off protection', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    await h.orchestrator.setEnabled(false);
    const starts = h.engine.starts;
    await h.orchestrator.recheck('смена сети', true);
    await h.orchestrator.recheck('пробуждение', false);
    expect(h.engine.starts).toBe(starts);
    expect(h.phase()).toBe('off');
  });

  it('leaves a running engine alone after wake-up and does not probe', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.probe.mockClear();
    await h.orchestrator.recheck('пробуждение', false);
    expect(h.probe).not.toHaveBeenCalled();
    expect(h.engine.starts).toBe(1);
  });

  it('keeps a strategy that still works on the new network', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.probe.mockClear();
    await h.orchestrator.recheck('смена сети', true);
    expect(h.probe).toHaveBeenCalledTimes(1);
    expect(h.engine.starts).toBe(1);
    expect(h.phase()).toBe('on');
  });

  it('searches again when the strategy fails on the new network twice in a row', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.answer([report(false), report(false)], report(true));
    await h.orchestrator.recheck('смена сети', true);
    expect(h.engine.stops).toBeGreaterThanOrEqual(1);
    expect(h.engine.starts).toBe(2);
    expect(h.phase()).toBe('on');
    expect(h.logs.join('\n')).toContain('смена сети');
  });

  it('forgives a single failed check and does nothing while offline', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.answer([report(false)], report(true));
    await h.orchestrator.recheck('смена сети', true);
    expect(h.engine.starts).toBe(1);
    h.answer([report(false, true)], report(false, true));
    await h.orchestrator.recheck('смена сети', true);
    expect(h.engine.starts).toBe(1);
    expect(h.phase()).toBe('on');
  });

  it('does not run in parallel with a selection', async () => {
    const h = harness();
    const pending = h.orchestrator.initialize();
    await h.orchestrator.recheck('смена сети', true);
    await pending;
    expect(h.engine.starts).toBe(1);
  });
});

describe('journal', () => {
  it('records every phase change with its explanation, once', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.engine.crash();
    const lines = h.logs.filter((line) => line.startsWith('Состояние zapret:'));
    expect(lines.some((line) => line.includes('on → error. Движок неожиданно завершился'))).toBe(true);
    expect(new Set(lines).size).toBe(lines.length);
    expect(lines.every((line) => !/(\w+) → \1\b/.test(line))).toBe(true);
  });
});

describe('a switch-off that cannot stop the engine', () => {
  it('does not claim the protection is off while winws2 still runs', async () => {
    const h = harness();
    await h.orchestrator.initialize();
    h.engine.stopFails = true;
    await h.orchestrator.setEnabled(false).catch(() => undefined);
    expect(h.engine.isRunning()).toBe(true);
    expect(h.orchestrator.getState()).toMatchObject({ phase: 'error', enabled: false });
    expect(h.orchestrator.getState().detail).toContain('winws2.exe');
  });
});
