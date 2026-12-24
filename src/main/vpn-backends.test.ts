import { describe, expect, it, vi } from 'vitest';
import { parseAwgConfig } from '../vpn/awg';
import { parseVlessLink } from '../vpn/vless';
import {
  AWG_EXECUTABLE,
  AWG_SERVICE_NAME,
  AWG_TUNNEL_NAME,
  createAwgBackend,
  createSingBoxBackend,
  SINGBOX_EXECUTABLE,
  type VpnFiles,
} from './vpn-backends';
import type { VpnEngineProcess } from './vpn-process';
import type { StoredProfile } from './vpn-store';

const resolveServer = vi.hoisted(() => vi.fn(async () => ({ address: '192.0.2.1', family: 4 })));
vi.mock('node:dns/promises', () => ({ lookup: resolveServer }));

const UUID = '3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f';
const KEY = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1eF3hJ5lM7oP9s=';
const vless = parseVlessLink(`vless://${UUID}@vpn.example.com:443?security=tls&sni=vpn.example.com`);
const awg = parseAwgConfig(`[Interface]
PrivateKey = ${KEY}
Address = 10.8.1.2/32
Jc = 5
Jmin = 10
Jmax = 50
S1 = 90
S2 = 120
H1 = 1234567891
H2 = 1234567892
H3 = 1234567893
H4 = 1234567894
[Peer]
PublicKey = ${KEY}
AllowedIPs = 0.0.0.0/0
Endpoint = awg.example.com:51820
`);
if (!vless.ok || !awg.ok) throw new Error('fixture');
const vlessProfile: StoredProfile = {
  kind: 'vless',
  vless: vless.value,
  info: { id: 'vpn-vless000001', name: 'v', kind: 'vless', endpoint: 'x', summary: '' },
  source: '',
};
const awgProfile: StoredProfile = {
  kind: 'awg',
  awg: awg.value,
  info: { id: 'vpn-awg00000001', name: 'a', kind: 'awg', endpoint: 'x', summary: '' },
  source: '',
};

function fakeFiles() {
  const written = new Map<string, string>();
  const files: VpnFiles = {
    write: async (file, text) => void written.set(file, text),
    remove: async (file) => void written.delete(file),
    exists: async () => true,
  };
  return { files, written };
}

function fakeEngine(checkCode = 0) {
  const exits: Array<() => void> = [];
  const engine = {
    start: vi.fn(async () => undefined),
    runOnce: vi.fn(async (spec: { args: string[] }) => ({
      code: spec.args[0] === 'check' ? checkCode : 0,
      output: checkCode ? ['FATAL decode config'] : [],
    })),
    stop: vi.fn(async () => undefined),
    dispose: vi.fn(async () => undefined),
    isRunning: () => true,
    onExit: (listener: (code: number | null) => void) => {
      exits.push(() => listener(1));
      return () => undefined;
    },
    getLog: () => ['WARN x'],
    onLog: () => () => undefined,
  };
  return { engine: engine as unknown as VpnEngineProcess & typeof engine, exits };
}

const noRules = { bypassApps: [], blockedApps: [], routingMode: 'all', selectedApps: [] } as const;

describe('sing-box backend probe', () => {
  it.each([
    ['utun4', 'utun4', true],
    ['en0', 'utun4', false],
    ['en0', 'en0', false],
  ] as const)('checks Mac split routing via %s and %s before starting', async (first, second, conflict) => {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine();
    const backend = createSingBoxBackend({
      engineRoot: '/test',
      runDirectory: '/run',
      engine,
      files,
      pickPort: async () => 40123,
      routeCommand: async (_, args) => ({
        code: 0,
        output: '  interface: ' + (args[2] === '1.1.1.1' ? first : second),
      }),
    });
    const starting = backend.start(
      vlessProfile,
      { ...noRules, macos: true, routingMode: 'selected', selectedApps: ['/Applications/Firefox.app'] },
      new AbortController().signal,
    );
    if (conflict) {
      await expect(starting).rejects.toThrow('Другой VPN');
      expect(written.size).toBe(0);
      expect(engine.start).not.toHaveBeenCalled();
    } else {
      await starting;
      expect(engine.start).toHaveBeenCalledOnce();
    }
  });
  it('runs standalone Mac Cisco without remote DNS, a probe listener or VLESS', async () => {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine();
    const probe = vi.fn(async () => false);
    const pickPort = vi.fn(async () => 40123);
    const backend = createSingBoxBackend({
      engineRoot: '/test',
      runDirectory: '/run',
      files,
      engine,
      probe,
      pickPort,
      routeCommand: async () => ({ code: 0, output: 'interface: en0' }),
    });
    const rules = {
      ...noRules,
      macos: true,
      routingMode: 'selected' as const,
      ciscoApps: ['/Applications/Work.app'],
      ciscoAdapter: 'utun4',
      ciscoAddress: '10.0.0.2',
    };
    await backend.start({ kind: 'sandbox' }, rules, new AbortController().signal);
    const json = [...written.values()][0];
    const config = JSON.parse(json);
    expect(config.inbounds).toMatchObject([{ type: 'tun', dns_mode: 'disabled' }]);
    expect(config.outbounds).toMatchObject([{ tag: 'direct' }, { tag: 'cisco', bind_interface: 'utun4' }]);
    expect(config.route.final).toBe('direct');
    expect(json).not.toMatch(/proxy|vless|dns-remote/);
    expect(await backend.probe()).toBe(true);
    expect(probe).not.toHaveBeenCalled();
    expect(pickPort).not.toHaveBeenCalled();
    await backend.stop();
    expect(await backend.probe()).toBe(false);
    await expect(
      backend.start({ kind: 'sandbox' }, { ...rules, macos: false }, new AbortController().signal),
    ).rejects.toThrow();
    await expect(
      backend.start({ kind: 'sandbox' }, { ...rules, macKillSwitch: true }, new AbortController().signal),
    ).rejects.toThrow();
  });
  it('starts a local probe proxy with fresh credentials, keeps them out of the log, and probes through it', async () => {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine();
    const probe = vi.fn().mockResolvedValue(true);
    const backend = createSingBoxBackend({
      engineRoot: 'C:\\e',
      runDirectory: 'C:\\run',
      engine,
      files,
      pickPort: async () => 40123,
      probe,
    });
    expect(await backend.probe()).toBe(false); // not started yet
    await backend.start(vlessProfile, { ...noRules }, new AbortController().signal);
    const config = JSON.parse([...written.values()][0]) as { inbounds: Array<Record<string, unknown>> };
    const inbound = config.inbounds[1] as { listen_port: number; users: Array<{ username: string; password: string }> };
    expect(inbound.listen_port).toBe(40123);
    expect(inbound.users[0].password).toHaveLength(32);
    expect(await backend.probe()).toBe(true);
    expect(probe).toHaveBeenCalledWith({ port: 40123, ...inbound.users[0] });
    expect(engine.start).toHaveBeenCalledWith(
      expect.objectContaining({
        secrets: expect.arrayContaining([inbound.users[0].password, inbound.users[0].username]),
      }),
      expect.any(AbortSignal),
    );
    await backend.stop();
    expect(await backend.probe()).toBe(false);
  });
});

describe('sing-box backend', () => {
  const rules = { ...noRules, bypassApps: ['C:\\a.exe'], blockedApps: ['C:\\b.exe'] };

  it('writes the config, checks it, then starts the engine with the rules', async () => {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine();
    const backend = createSingBoxBackend({ engineRoot: 'C:\\e', runDirectory: 'C:\\run', engine, files });
    await backend.start(vlessProfile, rules, new AbortController().signal);
    const [file, text] = [...written.entries()][0];
    const config = JSON.parse(text) as { route: { rules: Array<Record<string, unknown>> }; log: { level: string } };
    expect(config.route.rules[0]).toMatchObject({ action: 'reject' });
    expect(config.log.level).toBe('info');
    expect(JSON.parse(text).outbounds[0]).toMatchObject({
      server: '192.0.2.1',
      tls: { server_name: 'vpn.example.com' },
    });
    expect(engine.runOnce).toHaveBeenCalledWith(
      expect.objectContaining({ executable: SINGBOX_EXECUTABLE, args: ['check', '-c', file] }),
      expect.any(Number),
    );
    expect(engine.start).toHaveBeenCalledWith(
      expect.objectContaining({ executable: SINGBOX_EXECUTABLE, args: ['run', '-c', file, '--disable-color'] }),
      expect.any(AbortSignal),
    );
    await backend.stop();
    expect(written.size).toBe(0); // the config with the secrets is removed
  });

  it('does not start the tunnel or persist credentials if endpoint DNS fails', async () => {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine();
    const backend = createSingBoxBackend({ engineRoot: 'bin', runDirectory: 'run', engine, files });
    resolveServer.mockRejectedValueOnce(new Error('private data'));
    await expect(backend.start(vlessProfile, rules, new AbortController().signal)).rejects.toThrow('Проверьте DNS');
    expect(written.size).toBe(0);
    expect(engine.start).not.toHaveBeenCalled();
  });

  it('resolves a named server over HTTPS, not through Windows DNS, when strict DNS is on', async () => {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine();
    const dohFetch = vi.fn(async () => JSON.stringify({ Answer: [{ type: 1, data: '203.0.113.5' }] }));
    const backend = createSingBoxBackend({ engineRoot: 'bin', runDirectory: 'run', engine, files, dohFetch });
    resolveServer.mockClear();
    await backend.start(vlessProfile, { ...rules, strictDns: true }, new AbortController().signal);
    expect(resolveServer).not.toHaveBeenCalled();
    expect(dohFetch).toHaveBeenCalledWith(expect.objectContaining({ address: '1.1.1.1' }), 'vpn.example.com');
    expect([...written.values()].join('')).toContain('203.0.113.5');
  });

  it('keeps the system lookup when strict DNS is off', async () => {
    const { files } = fakeFiles();
    const { engine } = fakeEngine();
    const dohFetch = vi.fn(async () => '');
    const backend = createSingBoxBackend({ engineRoot: 'bin', runDirectory: 'run', engine, files, dohFetch });
    resolveServer.mockClear();
    await backend.start(vlessProfile, { ...rules, strictDns: false }, new AbortController().signal);
    expect(resolveServer).toHaveBeenCalledTimes(1);
    expect(dohFetch).not.toHaveBeenCalled();
  });

  it('does not start the tunnel if the HTTPS lookup fails too', async () => {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine();
    const dohFetch = vi.fn(async () => {
      throw new Error('blocked');
    });
    const backend = createSingBoxBackend({ engineRoot: 'bin', runDirectory: 'run', engine, files, dohFetch });
    await expect(
      backend.start(vlessProfile, { ...rules, strictDns: true }, new AbortController().signal),
    ).rejects.toThrow('Проверьте DNS');
    expect(written.size).toBe(0);
    expect(engine.start).not.toHaveBeenCalled();
  });

  it('does not start when the check fails and removes the config', async () => {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine(1);
    const backend = createSingBoxBackend({ engineRoot: 'C:\\e', runDirectory: 'C:\\run', engine, files });
    await expect(backend.start(vlessProfile, rules, new AbortController().signal)).rejects.toThrow('проверку');
    expect(engine.start).not.toHaveBeenCalled();
    expect(written.size).toBe(0);
  });

  it('refuses an AmneziaWG profile', async () => {
    const { files } = fakeFiles();
    const backend = createSingBoxBackend({
      engineRoot: 'C:\\e',
      runDirectory: 'C:\\run',
      engine: fakeEngine().engine,
      files,
    });
    await expect(backend.start(awgProfile, rules, new AbortController().signal)).rejects.toThrow();
  });
});

describe('AmneziaWG backend', () => {
  function setup(serviceStates: string[]) {
    const { files, written } = fakeFiles();
    const { engine } = fakeEngine();
    const queue = [...serviceStates];
    const run = vi.fn(async () => ({ code: 0, output: queue.length > 1 ? queue.shift()! : (queue[0] ?? 'STOPPED') }));
    const backend = createAwgBackend({
      engineRoot: 'C:\\e',
      runDirectory: 'C:\\run',
      scPath: 'C:\\Windows\\System32\\sc.exe',
      engine,
      files,
      run,
      pollMs: 10,
      waitUpMs: 500,
    });
    return { backend, engine, written, run };
  }

  it('installs the tunnel service from a regenerated config and removes both on stop', async () => {
    const { backend, engine, written, run } = setup(['STATE : 4  RUNNING']);
    await backend.start(awgProfile, { ...noRules }, new AbortController().signal);
    const [file, text] = [...written.entries()][0];
    expect(file).toContain(`${AWG_TUNNEL_NAME}.conf`);
    expect(text).toContain('Jc = 5');
    expect(engine.runOnce).toHaveBeenCalledWith(
      { executable: AWG_EXECUTABLE, args: ['/installtunnelservice', file] },
      expect.any(Number),
    );
    expect(run).toHaveBeenCalledWith('C:\\Windows\\System32\\sc.exe', ['query', AWG_SERVICE_NAME], expect.any(Number));
    expect(backend.isRunning()).toBe(true);
    await backend.stop();
    expect(engine.runOnce).toHaveBeenLastCalledWith(
      { executable: AWG_EXECUTABLE, args: ['/uninstalltunnelservice', AWG_TUNNEL_NAME] },
      expect.any(Number),
    );
    expect(written.size).toBe(0);
    expect(backend.isRunning()).toBe(false);
  });

  it('waits until the service is running', async () => {
    const { backend } = setup(['STATE : 2  START_PENDING', 'STATE : 4  RUNNING']);
    await backend.start(awgProfile, { ...noRules }, new AbortController().signal);
    expect(backend.isRunning()).toBe(true);
    await backend.stop();
  });

  it('removes the service and the config when it never comes up', async () => {
    const { backend, engine, written } = setup(['STATE : 1  STOPPED']);
    const failing = createAwgBackend({
      engineRoot: 'C:\\e',
      runDirectory: 'C:\\run',
      scPath: 'sc',
      engine,
      files: {
        write: async (f, t) => void written.set(f, t),
        remove: async (f) => void written.delete(f),
        exists: async () => true,
      },
      run: async () => ({ code: 0, output: 'STOPPED' }),
      waitUpMs: 30,
    });
    await expect(failing.start(awgProfile, { ...noRules }, new AbortController().signal)).rejects.toThrow('вовремя');
    expect(written.size).toBe(0);
    expect(backend.isRunning()).toBe(false);
  });

  it('reports when the service stops by itself', async () => {
    const { backend } = setup(['RUNNING', 'RUNNING', 'STOPPED']);
    const onExit = vi.fn();
    await backend.start(awgProfile, { ...noRules }, new AbortController().signal);
    backend.onExit(onExit);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(backend.isRunning()).toBe(false);
  });

  it('fails clearly when the service cannot be installed', async () => {
    const { files } = fakeFiles();
    const { engine } = fakeEngine();
    engine.runOnce.mockImplementation(async (spec: { args: string[] }) => ({
      code: spec.args[0] === '/installtunnelservice' ? 1 : 0,
      output: [],
    }));
    const backend = createAwgBackend({
      engineRoot: 'C:\\e',
      runDirectory: 'C:\\run',
      scPath: 'sc',
      engine,
      files,
      run: async () => ({ code: 1, output: '' }),
    });
    await expect(backend.start(awgProfile, { ...noRules }, new AbortController().signal)).rejects.toThrow(
      'службу туннеля',
    );
  });
});
