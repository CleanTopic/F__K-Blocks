import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { whenWindowReady } from './window-ready';

afterEach(() => vi.useRealTimers());

describe('whenWindowReady', () => {
  it('resolves on the first paint and never reports a timeout', async () => {
    vi.useFakeTimers();
    const window = new EventEmitter();
    const onTimeout = vi.fn();
    const ready = whenWindowReady(window, 15_000, onTimeout);
    window.emit('ready-to-show');
    await ready;
    vi.advanceTimersByTime(60_000);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(window.listenerCount('ready-to-show')).toBe(0);
    expect(window.listenerCount('closed')).toBe(0);
  });

  it('resolves when the window is closed first', async () => {
    const window = new EventEmitter();
    const ready = whenWindowReady(window, 15_000);
    window.emit('closed');
    await expect(ready).resolves.toBeUndefined();
  });

  it('gives up after the timeout and says so once', async () => {
    vi.useFakeTimers();
    const window = new EventEmitter();
    const onTimeout = vi.fn();
    const ready = whenWindowReady(window, 15_000, onTimeout);
    vi.advanceTimersByTime(14_999);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await ready;
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(window.listenerCount('ready-to-show')).toBe(0);
    window.emit('ready-to-show');
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});
