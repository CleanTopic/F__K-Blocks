import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { networkFingerprint, watchNetwork } from './network-watch';

describe('networkFingerprint', () => {
  it('ignores loopback, link-local addresses and the tunnels of the app itself', () => {
    const read = (() => ({
      Ethernet: [
        { address: '192.168.1.5', internal: false },
        { address: 'fe80::1', internal: false },
      ],
      Loopback: [{ address: '127.0.0.1', internal: true }],
      'sing-box': [{ address: '172.19.0.1', internal: false }],
      'fkb-vpn': [{ address: '10.8.1.2', internal: false }],
      Wifi: [{ address: '169.254.3.3', internal: false }],
    })) as never;
    expect(networkFingerprint(read)).toBe('Ethernet=192.168.1.5');
  });
});

describe('watchNetwork', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports a change only after it has settled, once', () => {
    let now = 'wifi=1';
    const onChange = vi.fn();
    const stop = watchNetwork({ fingerprint: () => now, onChange, intervalMs: 1000, settleMs: 3000 });
    vi.advanceTimersByTime(5000);
    expect(onChange).not.toHaveBeenCalled();
    now = 'wifi=2';
    vi.advanceTimersByTime(2000);
    now = 'wifi=3'; // still flapping
    vi.advanceTimersByTime(2000);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('wifi=1', 'wifi=3');
    vi.advanceTimersByTime(10_000);
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
  });

  it('stays silent when the network goes away and comes back unchanged inside the settle time', () => {
    let now = 'wifi=1';
    const onChange = vi.fn();
    watchNetwork({ fingerprint: () => now, onChange, intervalMs: 1000, settleMs: 3000 });
    now = '';
    vi.advanceTimersByTime(1000);
    now = 'wifi=1';
    vi.advanceTimersByTime(10_000);
    expect(onChange).not.toHaveBeenCalled();
  });
});
