import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShutdown } from './shutdown';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createShutdown', () => {
  it('runs the orderly shutdown once for any number of callers and does not kill', async () => {
    const orderly = vi.fn(async () => {});
    const kill = vi.fn();
    const shutdown = createShutdown(orderly, kill, 10_000);
    const [a, b] = await Promise.all([shutdown.run(), shutdown.run()]);
    expect(orderly).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ timedOut: false });
    expect(b).toBe(a);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(kill).not.toHaveBeenCalled();
  });

  it('kills the engines and still resolves when the orderly shutdown hangs', async () => {
    const kill = vi.fn();
    const shutdown = createShutdown(() => new Promise(() => {}), kill, 10_000);
    const result = shutdown.run();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ timedOut: true });
    expect(kill).toHaveBeenCalledTimes(1);
  });

  it('survives an orderly shutdown that throws', async () => {
    const shutdown = createShutdown(() => Promise.reject(new Error('boom')), vi.fn(), 10_000);
    expect(await shutdown.run()).toEqual({ timedOut: false });
  });
});
