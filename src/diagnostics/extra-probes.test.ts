import { describe, expect, it, vi } from 'vitest';
import { isSameSiteRedirect, judgeHttpAnswer, httpTargets, probeExtra } from './extra-probes';
import type { ServicePlan } from '../shared/service-plan';
import { buildServicePlan } from '../shared/service-plan';
import { defaultSettings } from '../shared/settings';

const plan = (overrides: Parameters<typeof buildServicePlan>[0] = defaultSettings()): ServicePlan =>
  buildServicePlan(overrides);
const signal = () => new AbortController().signal;

describe('isSameSiteRedirect', () => {
  it.each([
    ['https://discord.com/', 'discord.com'],
    ['https://www.youtube.com/', 'www.youtube.com'],
    ['https://www.youtube.com/?gl=RU', 'youtube.com'],
    ['https://youtube.com/', 'www.youtube.com'],
    ['/ru/', 'discord.com'],
    ['http://m.youtube.com/', 'youtube.com'],
  ])('%s is the same site as %s', (location, host) => {
    expect(isSameSiteRedirect(location, host)).toBe(true);
  });

  it.each([
    ['http://warning.rt.ru/?id=1', 'discord.com'],
    ['https://blocked.example/stub', 'www.youtube.com'],
    ['http://notyoutube.com/', 'youtube.com'],
    ['http://youtube.com.evil.example/', 'youtube.com'],
    ['javascript:alert(1)', 'youtube.com'],
    ['ftp://youtube.com/', 'youtube.com'],
    ['http://[::', 'youtube.com'],
  ])('%s is not the same site as %s', (location, host) => {
    expect(isSameSiteRedirect(location, host)).toBe(false);
  });
});

describe('judgeHttpAnswer', () => {
  it('accepts success and a redirect to the same site', () => {
    expect(judgeHttpAnswer({ status: 200 }, 'discord.com').ok).toBe(true);
    expect(judgeHttpAnswer({ status: 301, location: 'https://discord.com/' }, 'discord.com').ok).toBe(true);
  });
  it('rejects a foreign redirect (block page), a redirect without Location, errors and no status', () => {
    expect(judgeHttpAnswer({ status: 302, location: 'http://warning.rt.ru/' }, 'discord.com').ok).toBe(false);
    expect(judgeHttpAnswer({ status: 302 }, 'discord.com').ok).toBe(false);
    expect(judgeHttpAnswer({ status: 400 }, 'discord.com').ok).toBe(false);
    expect(judgeHttpAnswer({ status: 403 }, 'discord.com').ok).toBe(false);
    expect(judgeHttpAnswer({ status: 503 }, 'discord.com').ok).toBe(false);
    expect(judgeHttpAnswer({ status: 0 }, 'discord.com').ok).toBe(false);
    expect(judgeHttpAnswer({ status: 100 }, 'discord.com').ok).toBe(false);
  });
});

describe('httpTargets', () => {
  it('takes the built-in services that are checked, and custom services given an http:// address', () => {
    const settings = defaultSettings();
    settings.services = [
      {
        id: 'svc-a',
        name: 'A',
        domains: ['a.example'],
        url: 'http://a.example/start',
        enabled: true,
        lastCheckedAt: null,
      },
      { id: 'svc-b', name: 'B', domains: ['b.example'], url: null, enabled: true, lastCheckedAt: null },
    ] as never;
    expect(httpTargets(plan(settings))).toEqual([
      { host: 'discord.com', path: '/' },
      { host: 'www.youtube.com', path: '/' },
      { host: 'a.example', path: '/start' },
    ]);
    settings.builtin.youtube = false;
    expect(httpTargets(plan(settings)).map((t) => t.host)).toEqual(['discord.com', 'a.example']);
  });

  it('is empty when nothing probes HTTP', () => {
    const settings = defaultSettings();
    settings.builtin = { discord: false, youtube: false };
    expect(httpTargets(plan(settings))).toEqual([]);
  });
});

describe('probeExtra', () => {
  it('HTTP: succeeds only when every target answers properly', async () => {
    const bad = vi.fn(async (target: { host: string }) =>
      target.host === 'www.youtube.com' ? null : { status: 301, location: `https://${target.host}/` },
    );
    const good = vi.fn(async (target: { host: string }) => ({ status: 301, location: `https://${target.host}/` }));
    const passed = await probeExtra('http', signal(), plan(), { httpGet: good });
    expect(passed).toMatchObject({ applicable: true, ok: true });
    expect(good).toHaveBeenCalledTimes(2);
    const failed = await probeExtra('http', signal(), plan(), { httpGet: bad });
    expect(failed).toMatchObject({ applicable: true, ok: false });
    expect(failed.detail).toContain('www.youtube.com');
    const blockPage = await probeExtra('http', signal(), plan(), {
      httpGet: async () => ({ status: 302, location: 'http://warning.rt.ru/' }),
    });
    expect(blockPage.ok).toBe(false);
  });

  it('HTTP: not applicable without targets', async () => {
    const settings = defaultSettings();
    settings.builtin = { discord: false, youtube: false };
    const outcome = await probeExtra('http', signal(), plan(settings), { httpGet: vi.fn() });
    expect(outcome.applicable).toBe(false);
  });

  it('QUIC: probes only for YouTube', async () => {
    const quic = vi.fn(async () => true);
    expect(await probeExtra('quic', signal(), plan(), { quic })).toMatchObject({ applicable: true, ok: true });
    expect(quic).toHaveBeenCalledWith('www.youtube.com', expect.anything());
    const settings = defaultSettings();
    settings.builtin.youtube = false;
    const skipped = await probeExtra('quic', signal(), plan(settings), { quic });
    expect(skipped.applicable).toBe(false);
    expect(quic).toHaveBeenCalledTimes(1);
  });

  it('QUIC: silence and transport errors are a failure, not an exception', async () => {
    expect((await probeExtra('quic', signal(), plan(), { quic: async () => false })).ok).toBe(false);
    expect(
      (
        await probeExtra('quic', signal(), plan(), {
          quic: async () => {
            throw new Error('getaddrinfo ENOTFOUND');
          },
        })
      ).ok,
    ).toBe(false);
  });

  it('propagates cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    const abort = () => Promise.reject(Object.assign(new Error('x'), { name: 'AbortError' }));
    await expect(probeExtra('quic', controller.signal, plan(), { quic: abort })).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(probeExtra('http', controller.signal, plan(), { httpGet: abort })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
