import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { probeTunnel } from './vpn-probe';

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function fakeProxy(status: number | ((url: string) => number)) {
  const seen: Array<{ url?: string; auth?: string }> = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers['proxy-authorization'] });
    res.statusCode = typeof status === 'number' ? status : status(req.url ?? '');
    res.end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, seen };
}

describe('probeTunnel', () => {
  it('asks the local probe proxy with its credentials and accepts a 204 answer', async () => {
    const proxy = await fakeProxy(204);
    expect(await probeTunnel({ port: proxy.port, username: 'u', password: 'p' })).toBe(true);
    expect(proxy.seen[0].url).toBe('http://cp.cloudflare.com/generate_204');
    expect(proxy.seen[0].auth).toBe(`Basic ${Buffer.from('u:p').toString('base64')}`);
  });

  it('tries the second target and then gives up on other answers', async () => {
    const proxy = await fakeProxy(502);
    expect(await probeTunnel({ port: proxy.port, username: 'u', password: 'p' })).toBe(false);
    expect(proxy.seen.map((request) => request.url)).toEqual([
      'http://cp.cloudflare.com/generate_204',
      'http://www.gstatic.com/generate_204',
    ]);
  });

  it('prefers the last working endpoint only for the same proxy session', async () => {
    const first = 'http://cp.cloudflare.com/generate_204';
    const second = 'http://www.gstatic.com/generate_204';
    let working = second;
    const proxy = await fakeProxy((url) => (url === working ? 204 : 502));
    const session = { port: proxy.port, username: 'u', password: 'p' };
    expect(await probeTunnel(session)).toBe(true);
    expect(await probeTunnel(session)).toBe(true);
    working = first;
    expect(await probeTunnel({ ...session })).toBe(true);
    expect(await probeTunnel(session)).toBe(true);
    expect(await probeTunnel(session)).toBe(true);
    expect(proxy.seen.map(({ url }) => url)).toEqual([first, second, second, first, second, first, first]);
  });

  it('bounds each request even when the proxy keeps sending provisional headers', async () => {
    const server = createServer((_req, res) => {
      const interval = setInterval(() => res.writeProcessing(), 10);
      const late = setTimeout(() => res.writeHead(204).end(), 750);
      res.once('close', () => {
        clearInterval(interval);
        clearTimeout(late);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    expect(await probeTunnel({ port, username: 'u', password: 'p' }, 100)).toBe(false);
  });

  it('is false when nothing listens', async () => {
    const proxy = await fakeProxy(204);
    servers.pop()!.close();
    expect(await probeTunnel({ port: proxy.port, username: 'u', password: 'p' }, 500)).toBe(false);
  });
});
