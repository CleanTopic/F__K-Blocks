import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { httpProbe, isBogonAddress, runServiceProbes } from './probes';
import { PROBE_TARGETS } from '../shared/config';

const smokeJob = { target: PROBE_TARGETS[0], protocol: 'HTTP/1.1' } as const;
const probeServiceSmoke = (signal: AbortSignal) => httpProbe(smokeJob, signal);

describe('Flowseal-inspired service probes', () => {
  it('confirms both primary pages in fast mode and still requires both to succeed', async () => {
    const report = await runServiceProbes(
      new AbortController().signal,
      async ({ target }) => ({ ok: target.serviceId !== 'youtube', detail: 'fixture' }),
      () => true,
      undefined,
      'full',
      { confirmOnly: true },
    );
    expect(report.results.map((r) => [r.serviceId, r.protocol])).toEqual([
      ['discord', 'HTTP/1.1'],
      ['youtube', 'HTTP/1.1'],
    ]);
    expect(report.ok).toBe(false);
  });

  it('requires both primary services and limits parallelism', async () => {
    let active = 0;
    let peak = 0;
    const report = await runServiceProbes(
      new AbortController().signal,
      async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active--;
        return { ok: true, detail: 'fixture' };
      },
      () => true,
    );
    expect(peak).toBeLessThanOrEqual(6);
    expect(report.ok).toBe(true);
    expect(report.score).toBe(100);
    expect(report.offline).toBe(false);
    expect(report.results).toHaveLength(42);
    expect(new Set(report.results.map((result) => result.protocol))).toEqual(
      new Set(['HTTP/1.1', 'TLS 1.2', 'TLS 1.3', 'ping']),
    );
  });

  it('keeps the score finite when there is nothing to probe', async () => {
    const report = await runServiceProbes(
      new AbortController().signal,
      async () => ({ ok: true, detail: 'fixture' }),
      () => true,
      { targets: [], checked: [] },
    );
    expect(report.score).toBe(0);
    expect(report.ok).toBe(false);
    expect(report.results).toHaveLength(0);
  });

  it('does not present a single reachable service as full success', async () => {
    const report = await runServiceProbes(
      new AbortController().signal,
      async (job) => ({
        ok: job.target.service === 'Discord',
        detail: 'fixture',
      }),
      () => true,
    );
    expect(report.ok).toBe(false);
    expect(report.score).toBeGreaterThan(0);
    expect(report.score).toBeLessThan(100);
    expect(report.results.filter((result) => result.service === 'YouTube').every((result) => !result.ok)).toBe(true);
  });

  it('treats failures and unavailable control targets as inconclusive while adapter exists', async () => {
    const failing = vi.fn(async () => {
      throw new Error('timeout');
    });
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
    const transport = vi.fn(
      (_job: Parameters<Parameters<typeof runServiceProbes>[1]>[0], signal: AbortSignal) =>
        new Promise<never>((_, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted++;
              reject(new DOMException('aborted', 'AbortError'));
            },
            { once: true },
          );
        }),
    );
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
    await expect(runServiceProbes(controller.signal, transport, () => true)).rejects.toMatchObject({
      name: 'AbortError',
    });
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
    const mock = vi.spyOn(https, 'request').mockImplementation(((
      _options: unknown,
      callback: (response: unknown) => void,
    ) => {
      request.end = () => {
        const response = new EventEmitter() as EventEmitter & {
          statusCode: number;
          headers: object;
          setEncoding: () => void;
        };
        response.statusCode = status;
        response.headers = { 'content-type': 'text/html' };
        response.setEncoding = vi.fn();
        callback(response);
        response.emit('data', html);
        response.emit('end');
      };
      return request;
    }) as typeof https.request);
    try {
      expect((await probeServiceSmoke(new AbortController().signal)).ok).toBe(expected);
    } finally {
      mock.mockRestore();
    }
  });

  it('rejects a 200 response from a captive portal', async () => {
    const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    request.destroy = vi.fn();
    const mock = vi.spyOn(https, 'request').mockImplementation(((
      _options: unknown,
      callback: (response: unknown) => void,
    ) => {
      request.end = () => {
        const response = new EventEmitter() as EventEmitter & {
          statusCode: number;
          headers: object;
          setEncoding: () => void;
        };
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
    } finally {
      mock.mockRestore();
    }
  });

  it.each([
    [[], 'DNS'],
    [['lookup'], 'подключение TCP'],
    [['lookup', 'connect'], 'рукопожатие TLS'],
    [['lookup', 'connect', 'secureConnect'], 'заголовки HTTP'],
  ] as const)('reports the timeout stage after %j', async (events, stage) => {
    const socket = Object.assign(new EventEmitter(), { remoteAddress: '1.1.1.1' });
    const request = Object.assign(new EventEmitter(), {
      destroy: vi.fn(),
      end: () => {
        request.emit('socket', socket);
        for (const event of events) socket.emit(event, null, '8.8.8.8');
      },
    });
    const mock = vi.spyOn(https, 'request').mockImplementation((() => request) as unknown as typeof https.request);
    try {
      const result = await httpProbe(smokeJob, new AbortController().signal, 5);
      expect(result.ok).toBe(false);
      expect(result.detail).toContain(stage);
      if (events.length >= 2) expect(result.detail).toContain('1.1.1.1');
    } finally {
      mock.mockRestore();
    }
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
    } finally {
      mock.mockRestore();
    }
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
    } finally {
      mock.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('custom service probes', () => {
  const custom = (overrides = {}) => ({
    target: {
      serviceId: 'svc-x',
      service: 'Steam',
      hostname: 'steampowered.com',
      decisive: true,
      reachOnly: true,
      scheme: 'https' as const,
      path: '/',
      ...overrides,
    },
    protocol: 'HTTP/1.1' as const,
  });
  function mockTransport(module: typeof https | typeof http, status: number) {
    const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    request.destroy = vi.fn();
    const spy = vi.spyOn(module, 'request').mockImplementation(((
      _options: unknown,
      callback: (response: unknown) => void,
    ) => {
      request.end = () => {
        const response = new EventEmitter() as EventEmitter & { statusCode: number; headers: object };
        response.statusCode = status;
        response.headers = {};
        callback(response);
      };
      return request;
    }) as unknown as typeof https.request);
    return spy;
  }

  it.each([200, 301, 403, 404])('counts any HTTP answer (%i) as reachable', async (status) => {
    const spy = mockTransport(https, status);
    try {
      expect((await httpProbe(custom(), new AbortController().signal)).ok).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('uses fixed ports: 443 for https and 80 for http, and passes the planned path', async () => {
    const secure = mockTransport(https, 200);
    try {
      await httpProbe(custom({ path: '/status?x=1' }), new AbortController().signal);
      expect(secure.mock.calls[0][0]).toMatchObject({ hostname: 'steampowered.com', port: 443, path: '/status?x=1' });
    } finally {
      secure.mockRestore();
    }
    const plain = mockTransport(http, 200);
    try {
      await httpProbe(custom({ scheme: 'http' }), new AbortController().signal);
      expect(plain.mock.calls[0][0]).toMatchObject({ hostname: 'steampowered.com', port: 80 });
    } finally {
      plain.mockRestore();
    }
  });

  it.each(['steampowered.com/../x', 'Steam.com', '127.0.0.1', 'a b.com', 'a.com\r\nHost: evil'])(
    'never contacts the invalid host %j',
    async (hostname) => {
      const spy = mockTransport(https, 200);
      try {
        expect((await httpProbe(custom({ hostname }), new AbortController().signal)).ok).toBe(false);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    },
  );

  it('falls back to "/" for an unsafe path', async () => {
    const spy = mockTransport(https, 200);
    try {
      await httpProbe(custom({ path: '/a b\r\nX: y' }), new AbortController().signal);
      expect(spy.mock.calls[0][0]).toMatchObject({ path: '/' });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('fail-fast screening probes', () => {
  const plan = {
    targets: PROBE_TARGETS,
    checked: [
      { id: 'discord', name: 'Discord' },
      { id: 'youtube', name: 'YouTube' },
    ],
  };

  it('cancels the other decisive request as soon as one fails and passes the timeout on', async () => {
    const seen: number[] = [];
    const report = await runServiceProbes(
      new AbortController().signal,
      (job, signal, timeoutMs) => {
        seen.push(timeoutMs);
        if (job.target.serviceId === 'discord') return Promise.resolve({ ok: false, detail: 'reset' });
        return new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' })), {
            once: true,
          }),
        );
      },
      () => true,
      plan,
      'web',
      { failFast: true, timeoutMs: 1500 },
    );
    expect(report.ok).toBe(false);
    expect(seen).toEqual([1500, 1500]);
    const youtube = report.results.find((result) => result.target === 'www.youtube.com');
    expect(youtube).toMatchObject({ ok: false, detail: expect.stringContaining('Не дожидались') });
  });

  it('still reports cancellation by the caller as an abort', async () => {
    const controller = new AbortController();
    const run = runServiceProbes(
      controller.signal,
      (_job, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { name: 'AbortError' })), {
            once: true,
          }),
        ),
      () => true,
      plan,
      'web',
      { failFast: true },
    );
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('recognises addresses a public site never resolves to', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '192.168.0.9', '172.20.0.1', '0.0.0.0', '::1'])
      expect(isBogonAddress(address)).toBe(true);
    for (const address of ['142.250.1.1', '172.32.0.1', '2a00:1450::1']) expect(isBogonAddress(address)).toBe(false);
  });
});

describe('cost of a failing candidate', () => {
  it('ends the screen at the first failure instead of waiting for the slowest key request', async () => {
    vi.useFakeTimers();
    try {
      const plan = {
        targets: PROBE_TARGETS,
        checked: [
          { id: 'discord', name: 'Discord' },
          { id: 'youtube', name: 'YouTube' },
        ],
      };
      const slowTimeout = (signal: AbortSignal, ms: number) =>
        new Promise<{ ok: boolean; detail: string }>((resolve, reject) => {
          const timer = setTimeout(() => resolve({ ok: false, detail: 'timeout' }), ms);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(Object.assign(new Error('x'), { name: 'AbortError' }));
            },
            { once: true },
          );
        });
      const run = (failFast: boolean) => {
        const started = Date.now();
        // Discord is reset after 150 ms; YouTube hangs until the 1800 ms timeout.
        const done = runServiceProbes(
          new AbortController().signal,
          (job, signal, timeoutMs) => slowTimeout(signal, job.target.serviceId === 'discord' ? 150 : timeoutMs),
          () => true,
          plan,
          'web',
          { failFast, timeoutMs: 1800 },
        ).then(() => Date.now() - started);
        void vi.advanceTimersByTimeAsync(2000);
        return done;
      };
      expect(await run(false)).toBe(1800);
      expect(await run(true)).toBe(150);
    } finally {
      vi.useRealTimers();
    }
  });
});

it('includes control HTTPS requests only when measuring the baseline', async () => {
  for (const includeControls of [false, true]) {
    const report = await runServiceProbes(
      new AbortController().signal,
      async ({ target }) => ({ ok: target.serviceId !== 'control', detail: 'fixture' }),
      () => true,
      undefined,
      'web',
      { includeControls },
    );
    expect(report.ok).toBe(true);
    expect(report.results.filter((r) => r.serviceId === 'control').map((r) => r.protocol)).toEqual(
      includeControls ? ['HTTPS', 'HTTPS'] : [],
    );
  }
});
