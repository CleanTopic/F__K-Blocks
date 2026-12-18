import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { httpProbe, runServiceProbes } from './probes';
import { PROBE_TARGETS } from '../shared/config';

const smokeJob = { target: PROBE_TARGETS[0], protocol: 'HTTP/1.1' } as const;
const probeServiceSmoke = (signal: AbortSignal) => httpProbe(smokeJob, signal);

describe('Flowseal-inspired service probes', () => {
  it('requires both primary services and limits parallelism', async () => {
    let active = 0;
    let peak = 0;
    const report = await runServiceProbes(new AbortController().signal, async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return { ok: true, detail: 'fixture' };
    }, () => true);
    expect(peak).toBeLessThanOrEqual(6);
    expect(report.ok).toBe(true);
    expect(report.score).toBe(100);
    expect(report.offline).toBe(false);
    expect(report.results).toHaveLength(42);
    expect(new Set(report.results.map((result) => result.protocol))).toEqual(new Set(['HTTP/1.1', 'TLS 1.2', 'TLS 1.3', 'ping']));
  });

  it('keeps the score finite when there is nothing to probe', async () => {
    const report = await runServiceProbes(new AbortController().signal, async () => ({ ok: true, detail: 'fixture' }), () => true, []);
    expect(report.score).toBe(0);
    expect(report.ok).toBe(false);
    expect(report.results).toHaveLength(0);
  });

  it('does not present a single reachable service as full success', async () => {
    const report = await runServiceProbes(new AbortController().signal, async (job) => ({
      ok: job.target.service === 'Discord', detail: 'fixture',
    }), () => true);
    expect(report.ok).toBe(false);
    expect(report.score).toBeGreaterThan(0);
    expect(report.score).toBeLessThan(100);
    expect(report.results.filter((result) => result.service === 'YouTube').every((result) => !result.ok)).toBe(true);
  });

  it('treats failures and unavailable control targets as inconclusive while adapter exists', async () => {
    const failing = vi.fn(async () => { throw new Error('timeout'); });
    const report = await runServiceProbes(new AbortController().signal, failing, () => true);
    expect(report.ok).toBe(false);
    expect(report.offline).toBe(false);
    expect(report.score).toBe(0);
    expect(report.results.every((result) => !result.ok && result.latencyMs === null)).toBe(true);
    expect((await runServiceProbes(new AbortController().signal, failing, () => false)).offline).toBe(true);
  });

  it('rejects on cancellation without scheduling the rest of the jobs', async () => {
    const controller = new AbortController();
    let aborted = 0;
    const transport = vi.fn((_job: Parameters<Parameters<typeof runServiceProbes>[1]>[0], signal: AbortSignal) => new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => { aborted++; reject(new DOMException('aborted', 'AbortError')); }, { once: true });
    }));
    const promise = runServiceProbes(controller.signal, transport, () => true);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).toHaveBeenCalledTimes(6);
    expect(aborted).toBe(6);
  });

  it('does not start any job for an already cancelled run', async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = vi.fn(async () => ({ ok: true, detail: 'fixture' }));
    await expect(runServiceProbes(controller.signal, transport, () => true)).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).not.toHaveBeenCalled();
  });
});

describe('HTTP identity verification', () => {
  it.each([
    [200, '<title>Discord - Talk</title>', true],
    [403, '<title>Discord</title>', false],
    [302, '<title>Discord</title>', false],
  ])('assesses HTTP status %i and service identity', async (status, html, expected) => {
    const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    request.destroy = vi.fn();
    const mock = vi.spyOn(https, 'request').mockImplementation(((_options: unknown, callback: (response: unknown) => void) => {
      request.end = () => {
        const response = new EventEmitter() as EventEmitter & { statusCode: number; headers: object; setEncoding: () => void };
        response.statusCode = status;
        response.headers = { 'content-type': 'text/html' };
        response.setEncoding = vi.fn();
        callback(response);
        response.emit('data', html);
        response.emit('end');
      };
      return request;
    }) as typeof https.request);
    try { expect((await probeServiceSmoke(new AbortController().signal)).ok).toBe(expected); }
    finally { mock.mockRestore(); }
  });

  it('rejects a 200 response from a captive portal', async () => {
    const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    request.destroy = vi.fn();
    const mock = vi.spyOn(https, 'request').mockImplementation(((_options: unknown, callback: (response: unknown) => void) => {
      request.end = () => {
        const response = new EventEmitter() as EventEmitter & { statusCode: number; headers: object; setEncoding: () => void };
        response.statusCode = 200;
        response.headers = { 'content-type': 'text/html' };
        response.setEncoding = vi.fn();
        callback(response);
        response.emit('data', '<html><title>Login to hotspot</title></html>');
        response.emit('end');
      };
      return request;
    }) as typeof https.request);
    try {
      expect((await probeServiceSmoke(new AbortController().signal)).ok).toBe(false);
    } finally { mock.mockRestore(); }
  });

  it('destroys its own request when cancelled', async () => {
    const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    request.end = vi.fn();
    request.destroy = vi.fn();
    const mock = vi.spyOn(https, 'request').mockImplementation((() => request) as unknown as typeof https.request);
    try {
      const controller = new AbortController();
      const promise = probeServiceSmoke(controller.signal);
      controller.abort();
      await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
      expect(request.destroy).toHaveBeenCalledOnce();
    } finally { mock.mockRestore(); }
  });

  it('returns an inconclusive result on timeout', async () => {
    vi.useFakeTimers();
    const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    request.end = vi.fn();
    request.destroy = vi.fn();
    const mock = vi.spyOn(https, 'request').mockImplementation((() => request) as unknown as typeof https.request);
    try {
      const promise = probeServiceSmoke(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(3000);
      expect((await promise).detail).toContain('время ожидания');
      expect(request.destroy).toHaveBeenCalledOnce();
    } finally { mock.mockRestore(); vi.useRealTimers(); }
  });
});
