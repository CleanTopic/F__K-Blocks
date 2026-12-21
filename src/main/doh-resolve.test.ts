import { describe, expect, it, vi } from 'vitest';
import { DOH_SERVERS, firstAddress, resolveViaDoh, type DohFetch } from './doh-resolve';

const answer = (...records: { type: number; data: string }[]) => JSON.stringify({ Status: 0, Answer: records });

describe('DNS over HTTPS for the VPN server', () => {
  it('asks servers by their address, never by a name that would need DNS itself', () => {
    for (const server of DOH_SERVERS) expect(server.address).toMatch(/^\d{1,3}(\.\d{1,3}){3}$/);
  });

  it('takes the first IPv4 address and ignores CNAMEs, garbage and other record types', () => {
    expect(firstAddress(answer({ type: 5, data: 'edge.example.net.' }, { type: 1, data: '192.0.2.7' }))).toBe(
      '192.0.2.7',
    );
    expect(firstAddress(answer({ type: 28, data: '2001:db8::1' }))).toBeNull();
    expect(firstAddress(answer({ type: 1, data: '1.2.3.4; calc' }))).toBeNull();
    expect(firstAddress('not json')).toBeNull();
    expect(firstAddress('{}')).toBeNull();
  });

  it('falls back to the second server when the first one fails or has no address', async () => {
    const fetch = vi.fn<DohFetch>(async (server) => {
      if (server.address === DOH_SERVERS[0].address) throw new Error('blocked');
      return answer({ type: 1, data: '198.51.100.9' });
    });
    await expect(resolveViaDoh('vpn.example.com', fetch)).resolves.toBe('198.51.100.9');
    expect(fetch.mock.calls.map(([server]) => server.address)).toEqual(DOH_SERVERS.map((s) => s.address));
    expect(fetch.mock.calls[0][1]).toBe('vpn.example.com');
  });

  it('stops at the first answer', async () => {
    const fetch = vi.fn<DohFetch>(async () => answer({ type: 1, data: '192.0.2.1' }));
    await resolveViaDoh('vpn.example.com', fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('fails with the same message as the system lookup and without the name in it', async () => {
    const fetch: DohFetch = async () => {
      throw new Error('timeout');
    };
    await expect(resolveViaDoh('secret.example.com', fetch)).rejects.toThrow('Проверьте DNS');
    await expect(resolveViaDoh('secret.example.com', fetch)).rejects.not.toThrow(/secret/);
  });
});
