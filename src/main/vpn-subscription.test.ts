import { describe, it, expect, vi } from 'vitest';
import { Readable } from 'node:stream';
import { downloadSubscription, publicAddress, subscriptionTitle, parseSubscription } from './vpn-subscription';

const request = vi.hoisted(() => vi.fn());
vi.mock('node:https', () => ({ get: request }));

describe('VLESS subscription', () => {
  it('excludes loopback, private, mapped, link-local and reserved addresses', () => {
    for (const address of [
      '127.0.0.1',
      '172.31.0.1',
      '10.2.0.3',
      '192.168.3.4',
      '::1',
      '::ffff:7f00:1',
      'fe80::a',
      'ff00::1',
      '100.64.1.1',
      '169.254.169.254',
      '198.18.0.1',
      '64:ff9b::a00:1',
      '2002:7f00::1',
      'fc00::1',
    ])
      expect(publicAddress(address), address).toBe(false);
    for (const address of ['1.1.1.1', '2606:4700:4700::1111']) expect(publicAddress(address)).toBe(true);
  });
  it('rejects invalid URLs without sending a request or returning credentials', async () => {
    for (const url of [
      'https://localhost',
      'https://0x7f000001',
      'https://[::1]',
      'https://[::ffff:127.0.0.1]',
      'http://example.org',
      'https://name:secret@example.org',
    ]) {
      const result = await downloadSubscription(url + '/secret');
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain('secret');
    }
    expect(request).not.toHaveBeenCalled();
  });
  it('receives a bounded HTTPS body and never follows a redirect', async () => {
    const url = 'https://sub.example.net/secret';
    const serve = (statusCode: number, body: string) =>
      request.mockImplementationOnce((_url, _options, resolve) => {
        resolve(
          Object.assign(Readable.from([Buffer.from(body)]), {
            statusCode,
            headers: { 'profile-title': 'Germany', location: 'https://localhost' },
          }),
        );
        return { on: vi.fn() };
      });
    serve(200, 'list');
    expect(await downloadSubscription(url)).toEqual({ ok: true, value: { text: 'list', title: 'Germany' } });
    serve(200, 'x'.repeat(1024 * 1024 + 1));
    expect((await downloadSubscription(url)).ok).toBe(false);
    serve(302, '');
    expect((await downloadSubscription(url)).ok).toBe(false);
    expect(request).toHaveBeenCalledTimes(3);
  });
  it('uses the display title or domain, hiding tokens', () => {
    const url = 'https://example.org/secret?token=abcd';
    expect(subscriptionTitle(url)).toBe('example.org');
    expect(subscriptionTitle(url, 'base64:' + Buffer.from('Мой VPN').toString('base64'))).toBe('Мой VPN');
    expect(subscriptionTitle(url, url)).toBe('example.org');
    expect(subscriptionTitle(url, 'secret abcd')).toBe('*** ***');
  });
  it('limits text size and avoids reflecting unknown fields', () => {
    expect(parseSubscription('a'.repeat(1024 * 1024 + 1)).ok).toBe(false);
    const result = parseSubscription('vless://3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f@example.com:443?secret=1');
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});
