import { describe, expect, it, vi } from 'vitest';
import { inspectConnectivity, type ProbeKind } from './connectivity';

describe('connectivity consent and outcomes', () => {
  it('does not contact targets without consent', async () => {
    const probe = vi.fn(async () => true);
    const results = await inspectConnectivity(['example.test'], false, probe);
    expect(probe).not.toHaveBeenCalled();
    expect(results.map((result) => result.status)).toEqual(['skipped', 'skipped', 'skipped', 'skipped']);
  });

  it('keeps protocols separate and reports failure', async () => {
    const probe = vi.fn(async (_target: string, kind: ProbeKind) => kind !== 'tls12');
    const results = await inspectConnectivity(['example.test'], true, probe);
    expect(results.map(({ kind, status }) => [kind, status])).toEqual([
      ['http1', 'ok'], ['tls12', 'error'], ['tls13', 'ok'], ['ping', 'ok'],
    ]);
  });

  it('aborts timed-out probes and allows later probes to complete', async () => {
    const probe = vi.fn((_target: string, kind: ProbeKind, signal: AbortSignal) => kind === 'http1'
      ? new Promise<boolean>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
      : Promise.resolve(true));
    const results = await inspectConnectivity(['example.test'], true, probe, 5);
    expect(results.map((result) => result.status)).toEqual(['timeout', 'ok', 'ok', 'ok']);
  });
});
