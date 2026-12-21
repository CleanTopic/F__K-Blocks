import { request } from 'node:http';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { MAC_PROXY_PORT } from '../engine/macos';
import { buildYoutubePac, startYoutubePac } from './youtube-pac';

const contexts: Array<{ close: () => Promise<void> }> = [];
afterEach(async () => Promise.all(contexts.splice(0).map((server) => server.close())));

describe('PAC service domains', () => {
  it('adds the domains of other services to the proxied set and rejects invalid ones', () => {
    const find = vm.runInNewContext(
      `${buildYoutubePac(['cdn.discord.com'], 19877, ['discord.com', 'Rutracker.org.'])}; FindProxyForURL`,
      {},
    ) as (url: string, host: string) => string;
    const proxy = 'SOCKS5 127.0.0.1:19877; SOCKS 127.0.0.1:19877; DIRECT';
    expect(find('https://discord.com/', 'discord.com')).toBe(proxy);
    expect(find('https://gateway.discord.com/', 'gateway.discord.com')).toBe(proxy);
    expect(find('https://rutracker.org/', 'rutracker.org')).toBe(proxy);
    expect(find('https://cdn.discord.com/', 'cdn.discord.com')).toBe('DIRECT');
    expect(find('https://example.com/', 'example.com')).toBe('DIRECT');
    expect(find('https://youtube.com/', 'youtube.com')).toBe(proxy);
    expect(() => buildYoutubePac([], 19877, ['bad domain'])).toThrow();
  });
});

describe('YouTube PAC', () => {
  it('routes only fixed YouTube domains and descendants, respects exclusions, and avoids DNS', () => {
    const source = buildYoutubePac(['example.com', 'private.youtube.com']);
    const sandbox = { dnsDomainIs: (host: string, suffix: string) => host.endsWith(suffix) };
    const find = vm.runInNewContext(`${source}; FindProxyForURL`, sandbox) as (url: string, host: string) => string;
    const proxy = `SOCKS5 127.0.0.1:${MAC_PROXY_PORT}; SOCKS 127.0.0.1:${MAC_PROXY_PORT}; DIRECT`;
    for (const host of [
      'youtube.com',
      'm.youtube.com',
      'youtu.be',
      'i.ytimg.com',
      'r.googlevideo.com',
      'youtubei.googleapis.com',
    ])
      expect(find(`https://${host}/`, host)).toBe(proxy);
    for (const [url, host] of [
      ['https://example.com/', 'example.com'],
      ['https://sub.example.com/', 'sub.example.com'],
      ['https://private.youtube.com/', 'private.youtube.com'],
      ['https://sub.private.youtube.com/', 'sub.private.youtube.com'],
      ['https://notyoutube.com/', 'notyoutube.com'],
      ['ftp://youtube.com/', 'youtube.com'],
      ['https://other.test/', 'other.test'],
    ])
      expect(find(url, host)).toBe('DIRECT');
  });

  it('uses a custom SOCKS port for tests and rejects ports that could not be a local proxy', () => {
    const find = vm.runInNewContext(`${buildYoutubePac([], 19877)}; FindProxyForURL`, {
      dnsDomainIs: (host: string, suffix: string) => host.endsWith(suffix),
    }) as (url: string, host: string) => string;
    expect(find('https://rr1---sn-a.googlevideo.com/', 'rr1---sn-a.googlevideo.com')).toBe(
      'SOCKS5 127.0.0.1:19877; SOCKS 127.0.0.1:19877; DIRECT',
    );
    for (const port of [0, 80, 65536, 1.5, Number.NaN]) expect(() => buildYoutubePac([], port)).toThrow();
  });

  it('normalises exclusions written with capitals or a trailing dot instead of failing', () => {
    const source = buildYoutubePac(['Example.COM', 'example.com.', 'private.youtube.com.']);
    expect(source).toBe(buildYoutubePac(['example.com', 'private.youtube.com']));
  });

  it('respects parent, exact and nested exclusions with the maximum list size', () => {
    const source = buildYoutubePac([
      ...Array.from({ length: 997 }, (_, i) => `host${i}.test`),
      'googleapis.com',
      'youtu.be',
      'private.youtube.com',
    ]);
    const find = vm.runInNewContext(`${source}; FindProxyForURL`) as (url: string, host: string) => string;
    for (const host of ['youtubei.googleapis.com', 'youtu.be', 'x.PRIVATE.youtube.com', 'youtube.com.other.test'])
      expect(find(`https://${host}/`, host)).toBe('DIRECT');
    expect(find('https://m.youtube.com/', 'M.YouTube.com')).toContain('SOCKS5');
  });

  it('rejects invalid exclusions instead of interpolating them into PAC source', () => {
    expect(() => buildYoutubePac(['example.com; return "SOCKS evil"'])).toThrow();
  });

  it('serves PAC only at an unguessable exact localhost URL with no cache', async () => {
    const server = await startYoutubePac(['example.com']);
    contexts.push(server);
    const url = new URL(server.url);
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.pathname).toMatch(/^\/[a-f0-9]{32}\.pac$/);
    const get = (pathname = url.pathname, host = url.host, method = 'GET') =>
      new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>(
        (resolve, reject) => {
          const req = request(
            { host: url.hostname, port: url.port, path: pathname, method, headers: { Host: host } },
            (res) => {
              let body = '';
              res.setEncoding('utf8');
              res.on('data', (part) => {
                body += part;
              });
              res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
            },
          );
          req.on('error', reject);
          req.end();
        },
      );
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toContain('application/x-ns-proxy-autoconfig');
    expect(ok.headers['cache-control']).toContain('no-store');
    expect(ok.body).toContain('example.com');
    expect((await get('/other.pac')).status).toBe(404);
    expect((await get(url.pathname, 'localhost')).status).toBe(404);
    expect((await get(url.pathname, url.host, 'POST')).status).toBe(405);
    const head = await get(url.pathname, url.host, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.body).toBe('');
  });
});
