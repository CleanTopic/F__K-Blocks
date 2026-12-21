import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createE2eHandler, startE2eControl, type E2eContext } from './e2e-control';
import { e2eBuild, e2eRequested, e2eVpnTiming } from './e2e-gate';

const context = (): E2eContext => ({
  userData: 'C:\\data',
  isPackaged: true,
  orchestrator: () => null,
  vpn: () => null,
  engine: () => null,
  loadPlan: async () => {
    throw new Error('unused');
  },
  inspect: async () => {
    throw new Error('unused');
  },
  hostlists: () => {
    throw new Error('unused');
  },
  appLog: () => 'log text',
  startup: () => 'done',
  updateSettings: async () => ({ ok: false, issues: [] }),
  scanApps: async () => [],
  quit: vi.fn(),
});

describe('e2e gate', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is off in a build without FKB_E2E_BUILD, whatever the environment says', () => {
    expect(e2eBuild()).toBe(false);
    expect(e2eRequested({ FKB_E2E_PORT: '1', FKB_E2E_TOKEN: 'x' })).toBe(false);
    expect(e2eVpnTiming({ FKB_E2E_VPN_TIMING: '{}' })).toBeUndefined();
  });

  it('needs the port and the token in an e2e build', () => {
    vi.stubGlobal('__FKB_E2E__', true);
    expect(e2eRequested({ FKB_E2E_PORT: '1' })).toBe(false);
    expect(e2eRequested({ FKB_E2E_TOKEN: 'x' })).toBe(false);
    expect(e2eRequested({ FKB_E2E_PORT: '1', FKB_E2E_TOKEN: 'x' })).toBe(true);
  });

  it('parses and validates the watchdog timing', () => {
    vi.stubGlobal('__FKB_E2E__', true);
    const base = { FKB_E2E_PORT: '1', FKB_E2E_TOKEN: 'x' };
    expect(
      e2eVpnTiming({
        ...base,
        FKB_E2E_VPN_TIMING: '{"probeIntervalMs":3000,"probeFailures":2,"backoffMs":[1000]}',
      }),
    ).toEqual({ probeIntervalMs: 3000, probeFailures: 2, backoffMs: [1000] });
    expect(e2eVpnTiming(base)).toBeUndefined();
    expect(() => e2eVpnTiming({ ...base, FKB_E2E_VPN_TIMING: '{"probeIntervalMs":1}' })).toThrow();
  });
});

describe('e2e handler', () => {
  it('answers fixed methods and refuses everything else', async () => {
    const handle = createE2eHandler(context());
    expect(await handle('ping', {})).toEqual({ pong: true });
    expect(await handle('app.log', {})).toBe('log text');
    await expect(handle('vpn.close', {})).rejects.toThrow('unknown vpn method');
    await expect(handle('vpn.getState', {})).rejects.toThrow('vpn is not ready');
    await expect(handle('fs.readFile', {})).rejects.toThrow('unknown method');
  });

  it('quits through the context', async () => {
    vi.useFakeTimers();
    const ctx = context();
    await createE2eHandler(ctx)('quit', {});
    vi.advanceTimersByTime(100);
    expect(ctx.quit).toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('e2e server', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
    vi.unstubAllGlobals();
  });

  it('refuses to start in a normal build', async () => {
    await expect(startE2eControl(context(), { FKB_E2E_PORT: '0', FKB_E2E_TOKEN: 't' })).rejects.toThrow('not enabled');
  });

  it('rejects requests without the token and serves those with it', async () => {
    vi.stubGlobal('__FKB_E2E__', true);
    server = await startE2eControl(context(), { FKB_E2E_PORT: '0', FKB_E2E_TOKEN: 'secret' });
    const { port } = server.address() as { port: number };
    const call = (headers: Record<string, string>, body: unknown) =>
      fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers, body: JSON.stringify(body) });
    expect((await call({}, { method: 'ping' })).status).toBe(403);
    expect((await call({ 'x-fkb-e2e': 'wrong' }, { method: 'ping' })).status).toBe(403);
    const ok = await call({ 'x-fkb-e2e': 'secret' }, { method: 'ping' });
    expect(await ok.json()).toEqual({ result: { pong: true } });
    const bad = await call({ 'x-fkb-e2e': 'secret' }, { method: 'nope' });
    expect(bad.status).toBe(500);
    expect(((await bad.json()) as { error: string }).error).toContain('unknown method');
    expect((await fetch(`http://127.0.0.1:${port}/`, { headers: { 'x-fkb-e2e': 'secret' } })).status).toBe(403);
  });
});
