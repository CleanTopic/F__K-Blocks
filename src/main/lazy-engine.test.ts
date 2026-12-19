import { describe, expect, it, vi } from 'vitest';
import type { EngineProcess } from './engine-process';
import { createLazyEngine } from './lazy-engine';

function fakeInner() {
  const exits = new Set<(code: number | null) => void>();
  const logs = new Set<(line: string) => void>();
  const inner: EngineProcess = {
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
    isRunning: () => false,
    onExit: (listener) => {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    getLog: () => [],
    onLog: (listener) => {
      logs.add(listener);
      return () => logs.delete(listener);
    },
  };
  return { inner, exits, logs };
}

describe('createLazyEngine', () => {
  it('attaches listeners registered before and after the first start to the inner engine', async () => {
    const { inner, exits, logs } = fakeInner();
    const lazy = createLazyEngine(async () => inner);
    lazy.onExit(() => {});
    lazy.onLog(() => {});
    await lazy.start('a', new AbortController().signal);
    lazy.onExit(() => {});
    expect(exits.size).toBe(2);
    expect(logs.size).toBe(1);
  });

  it('unsubscribing through the proxy also removes the listener from the inner engine', async () => {
    const { inner, exits, logs } = fakeInner();
    const lazy = createLazyEngine(async () => inner);
    const offBefore = lazy.onExit(() => {});
    const offLogBefore = lazy.onLog(() => {});
    await lazy.start('a', new AbortController().signal);
    const offAfter = lazy.onExit(() => {});
    offBefore();
    offLogBefore();
    expect(exits.size).toBe(1);
    expect(logs.size).toBe(0);
    offAfter();
    expect(exits.size).toBe(0);
  });

  it('unsubscribing before the inner engine exists subscribes nothing later', async () => {
    const { inner, exits } = fakeInner();
    const lazy = createLazyEngine(async () => inner);
    lazy.onExit(() => {})();
    await lazy.start('a', new AbortController().signal);
    expect(exits.size).toBe(0);
  });

  it('refuses to start after dispose', async () => {
    const lazy = createLazyEngine(async () => fakeInner().inner);
    await lazy.dispose();
    await expect(lazy.start('a', new AbortController().signal)).rejects.toThrow();
  });
});
