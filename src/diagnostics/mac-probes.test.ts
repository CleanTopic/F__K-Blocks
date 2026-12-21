import { describe, it, expect, vi } from 'vitest';
import { PROBE_MAX_BODY_BYTES, PROBE_TARGETS, PROBE_TIMEOUT_MS } from '../shared/config';
import { serviceVerdict } from '../shared/availability';
import { macWebProbe, probeMacServices } from './mac-probes';
import { DEFAULT_PROBE_PLAN } from './probes';
const youtube = PROBE_TARGETS.find((t) => t.hostname === 'www.youtube.com')!;
const response = (body: string, status = 200, mime = 'text/html') =>
  new Response(body, { status, headers: { 'Content-Type': mime } });
describe('macOS web probes', () => {
  it('uses the screen budget only for that wave and skips control requests', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const request = vi.fn(async () => response('<title>Discord</title><title>YouTube</title>'));
    const signal = new AbortController().signal;
    try {
      await probeMacServices(signal, DEFAULT_PROBE_PLAN, request, { timeoutMs: 1200, includeControls: true });
      await probeMacServices(signal, DEFAULT_PROBE_PLAN, request, { confirmOnly: true });
      expect(request).toHaveBeenCalledTimes(4);
      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([1200, 1200, PROBE_TIMEOUT_MS, PROBE_TIMEOUT_MS]);
    } finally {
      timeout.mockRestore();
    }
  });
  it('confirms a split title without waiting for the transport to finish cancelling', async () => {
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    const body = new ReadableStream({
      start(controller) {
        for (const part of ['<tit', 'le>You', 'Tube</title>']) controller.enqueue(new TextEncoder().encode(part));
      },
      cancel,
    });
    const result = await macWebProbe(
      youtube,
      new AbortController().signal,
      async () => new Response(body, { headers: { 'Content-Type': 'text/html' } }),
    );
    expect(result.ok).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('runs only enabled decisive web requests on the supplied transport', async () => {
    const request = vi.fn(async (url: string) =>
      response(url.includes('discord') ? '<title>Discord</title>' : '<title>YouTube</title>'),
    );
    const report = await probeMacServices(new AbortController().signal, DEFAULT_PROBE_PLAN, request);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledWith(
      'https://www.youtube.com/',
      expect.objectContaining({ credentials: 'omit', redirect: 'manual', cache: 'no-store' }),
    );
    expect(report.ok).toBe(true);
    expect(serviceVerdict(report.results, 'youtube')).toBe('available');
    expect(report.results.every((result) => result.protocol === 'HTTPS')).toBe(true);
  });
  it.each([
    ['<title>YouTube</title>', 302, 'text/html'],
    ['<title>YouTube</title>', 200, 'text/plain'],
    ['<title>WiFi login</title>', 200, 'text/html'],
    [' '.repeat(PROBE_MAX_BODY_BYTES) + '<title>YouTube</title>', 200, 'text/html'],
  ])('rejects invalid responses %#', async (body, status, mime) => {
    expect(
      (await macWebProbe(youtube, new AbortController().signal, async () => response(body, status, mime))).ok,
    ).toBe(false);
  });
  it('does not send credentials or follow a redirect for a custom target', async () => {
    const request = vi.fn(async () => response('', 302));
    const target = { ...youtube, hostname: 'example.org', path: '/test?q=1', reachOnly: true };
    expect((await macWebProbe(target, new AbortController().signal, request)).ok).toBe(true);
    expect(request).toHaveBeenCalledWith(
      'https://example.org/test?q=1',
      expect.objectContaining({ credentials: 'omit', redirect: 'manual' }),
    );
    await macWebProbe({ ...target, hostname: 'localhost' }, new AbortController().signal, request);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('aborts instead of publishing a failure on cancellation', async () => {
    const controller = new AbortController();
    const request = async () => {
      controller.abort();
      throw new Error('closed');
    };
    await expect(probeMacServices(controller.signal, DEFAULT_PROBE_PLAN, request)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
