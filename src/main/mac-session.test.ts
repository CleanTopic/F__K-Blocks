import { describe, expect, it, vi } from 'vitest';
import { buildServicePlan } from '../shared/service-plan';
import { defaultSettings } from '../shared/settings';
import { MAC_PROXY_PORT } from '../engine/macos';
import { probeMac } from './mac-session';

const ses = vi.hoisted(() => ({
  setProxy: vi.fn(async () => {}),
  forceReloadProxyConfig: vi.fn(async () => {}),
  closeAllConnections: vi.fn(async () => {}),
  fetch: vi.fn(
    async (url: string) =>
      new Response(url.includes('discord') ? '<title>Discord</title>' : '<title>YouTube</title>', {
        headers: { 'Content-Type': 'text/html' },
      }),
  ),
}));
vi.mock('electron', () => ({ session: { fromPartition: () => ses } }));

describe('isolated macOS diagnostics', () => {
  it('retries failed setup, reuses only proxy configuration, and discards sockets between attempts', async () => {
    const signal = new AbortController().signal;
    const plan = buildServicePlan(defaultSettings());
    ses.setProxy.mockRejectedValueOnce(new Error('setup'));
    await expect(probeMac(signal, plan)).rejects.toThrow('setup');
    expect(ses.fetch).not.toHaveBeenCalled();
    await probeMac(signal, plan, 'web');
    await probeMac(signal, plan);
    expect(ses.setProxy).toHaveBeenCalledTimes(2);
    expect(ses.forceReloadProxyConfig).toHaveBeenCalledOnce();
    expect(ses.forceReloadProxyConfig.mock.invocationCallOrder[0]).toBeLessThan(ses.fetch.mock.invocationCallOrder[0]);
    expect(ses.setProxy).toHaveBeenLastCalledWith({
      mode: 'fixed_servers',
      proxyRules: 'socks5://127.0.0.1:' + MAC_PROXY_PORT,
    });
    expect(ses.closeAllConnections).toHaveBeenCalledOnce();
    expect(ses.fetch).toHaveBeenCalledTimes(4);
    expect(ses.closeAllConnections.mock.invocationCallOrder[0]).toBeLessThan(ses.fetch.mock.invocationCallOrder[2]);
  });
});
