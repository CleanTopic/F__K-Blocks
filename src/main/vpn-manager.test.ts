import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VpnProfileInfo, VpnProfileKind, VpnSettings, VpnState } from '../shared/contracts';
import { parseVpnSettings, defaultVpnSettings } from '../shared/vpn';
import { parseAwgConfig } from '../vpn/awg';
import { parseVlessLink } from '../vpn/vless';
import { VpnManager, sandboxPrograms, type VpnBackend, type VpnRules } from './vpn-manager';
import type { StoredProfile } from './vpn-store';

const UUID = '3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f';
const vlessParsed = parseVlessLink(`vless://${UUID}@vpn.example.com:443?security=tls&sni=vpn.example.com`);
if (!vlessParsed.ok) throw new Error('fixture');
const KEY = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1eF3hJ5lM7oP9s=';
const awgParsed = parseAwgConfig(`[Interface]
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
if (!awgParsed.ok) throw new Error('fixture');

const info = (id: string, kind: VpnProfileKind): VpnProfileInfo => ({
  id,
  name: id,
  kind,
  endpoint: 'x:1',
  summary: '',
});
const stored: Record<string, StoredProfile> = {
  'vpn-vless000001': { kind: 'vless', info: info('vpn-vless000001', 'vless'), vless: vlessParsed.value, source: '' },
  'vpn-awg00000001': { kind: 'awg', info: info('vpn-awg00000001', 'awg'), awg: awgParsed.value, source: '' },
};

function fakeBackend(installed = true) {
  const exits = new Set<() => void>();
  let running = false;
  const calls: Array<{ rules: VpnRules }> = [];
  const backend = {
    startError: null as Error | null,
    stopped: 0,
    killed: 0,
    calls,
    async isInstalled() {
      return installed;
    },
    async start(_profile: StoredProfile, rules: VpnRules) {
      calls.push({ rules });
      if (backend.startError) throw backend.startError;
      running = true;
    },
    async stop() {
      backend.stopped++;
      running = false;
    },
    isRunning: () => running,
    killNow() {
      backend.killed++;
    },
    probeResult: true,
    async probe() {
      return backend.probeResult;
    },
    onExit(listener: () => void) {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    crash() {
      running = false;
      for (const listener of exits) listener();
    },
    /** The process dies without any exit event reaching the manager. */
    vanish() {
      running = false;
    },
    getLog: () => ['WARN something'],
    async cleanup() {},
    async dispose() {},
  };
  return backend satisfies VpnBackend & Record<string, unknown>;
}

function harness(
  overrides: {
    settings?: Partial<VpnSettings>;
    supported?: boolean;
    macos?: boolean;
    browserProxyActive?: () => boolean;
    installed?: boolean;
    picks?: Array<string | null>;
    /** Kill-switch rules left behind by an earlier run of the app. */
    killSwitchActive?: boolean;
    cisco?: boolean;
    /** What the scan of installed programs finds, and the saved paths that are gone from the disk. */
    scan?: string[];
    missing?: string[];
  } = {},
) {
  let settings: VpnSettings = {
    ...defaultVpnSettings(),
    experimental: true,
    activeProfileId: 'vpn-vless000001',
    ...overrides.settings,
  };
  const vless = fakeBackend(overrides.installed);
  const awg = fakeBackend(overrides.installed);
  const firewall = { apply: vi.fn(async () => undefined), clear: vi.fn(async () => undefined) };
  const rulesInstalled = { value: overrides.killSwitchActive ?? false };
  const killSwitch = {
    clearDns: vi.fn(async () => {}),
    requestClose: vi.fn(async (_programs: readonly string[]) => undefined),
    apply: vi.fn(async (_programs: readonly string[], _addresses: readonly string[]) => {
      rulesInstalled.value = true;
    }),
    clear: vi.fn(async () => {
      rulesInstalled.value = false;
    }),
    isActive: vi.fn(async () => rulesInstalled.value),
  };
  const states: VpnState[] = [];
  const journal: string[] = [];
  const picks = [...(overrides.picks ?? [])];
  const profiles = {
    list: async () => Object.values(stored).map((profile) => profile.info),
    get: async (id: string) => stored[id] ?? null,
    import: async (text: string) =>
      text.startsWith('vless://')
        ? { ok: true as const, info: info('vpn-vless000001', 'vless') }
        : { ok: false as const, message: 'bad' },
    refreshSubscription: vi.fn(async (id: string) =>
      id === 'old'
        ? { ok: true as const, info: info('vpn-vless000001', 'vless'), added: 2, skipped: 1 }
        : { ok: false as const, message: 'missing' },
    ),
    remove: async (id: string) => id in stored,
  };
  const cisco = { installed: async () => !!overrides.cisco, open: vi.fn(async () => !!overrides.cisco) };
  const ciscoGuard = {
    ...killSwitch,
    apply: vi.fn(async (_paths: readonly string[], _addresses: readonly string[]) => {}),
    clear: vi.fn(async () => {}),
  };
  const manager = new VpnManager({
    ciscoGuard,
    ciscoStatus: async () => ({
      installed: true,
      connected: !!overrides.cisco,
      adapter: overrides.cisco ? (overrides.macos ? 'utun4' : 'Cisco 1') : undefined,
      ipv4Mode: 'Split Include',
      addresses: overrides.cisco ? ['10.1.2.3'] : [],
    }),
    cisco,
    supported: overrides.supported ?? true,
    macos: overrides.macos,
    browserProxyActive: overrides.browserProxyActive,
    readSettings: async () => structuredClone(settings),
    writeSettings: async (next) => {
      settings = structuredClone(next);
    },
    profiles,
    backends: { vless, awg },
    firewall,
    killSwitch,
    log: (message: string) => journal.push(message),
    installedPaths: async () => overrides.scan ?? [],
    fileExists: (file) => !(overrides.missing ?? []).includes(file),
    timing: { probeIntervalMs: 1000, probeFailures: 2, backoffMs: [100, 200] },
    pickProgram: async () => picks.shift() ?? null,
    pickConfigFile: async () => null,
    onState: (state) => states.push(state),
  });
  return {
    manager,
    ciscoGuard,
    cisco,
    profiles,
    vless,
    awg,
    firewall,
    killSwitch,
    rulesInstalled,
    states,
    journal,
    overrides,
    settings: () => settings,
  };
}

describe('VpnManager on macOS', () => {
  const settings = {
    routingMode: 'selected' as const,
    selectedApps: ['/Applications/App.app'],
    killSwitch: true,
    bypassApps: ['/bin/ls'],
  };

  it('persists Mac assignments separately and freezes them until disconnect', async () => {
    const h = harness({ macos: true });
    const path = '/Applications/Browser.app';
    const routes = [
      { path, route: 'vless' },
      { path: '/System/Applications/Notes.app', route: 'block' },
    ];
    expect((await h.manager.applyRoutes(routes, () => false)).ok).toBe(false);
    for (const invalid of [
      { path, route: 'zapret' },
      { path: '/Applications/../Bad.app', route: 'block' },
      { path: '/tmp/Test.app', route: 'vless' },
    ])
      expect((await h.manager.applyRoutes([invalid], () => true)).ok).toBe(false);
    expect((await h.manager.applyRoutes(routes, () => true)).ok).toBe(true);
    expect(parseVpnSettings(h.settings()).macRoutes).toEqual(routes);
    expect((await h.manager.connect()).ok).toBe(true);
    expect(h.vless.calls[0].rules).toMatchObject({
      routingMode: 'selected',
      selectedApps: [path],
      blockedApps: [routes[1].path],
      macos: true,
    });
    expect((await h.manager.applyRoutes([], () => true)).ok).toBe(false);
    await h.manager.disconnect();
    expect((await h.manager.applyRoutes([], () => true)).ok).toBe(true);
    expect((await h.manager.getState()).settings.routingMode).toBe('all');
    await h.manager.close();
  });
  it.each(['cisco', 'block', 'direct'] as const)(
    'starts Mac %s without reading or testing a VLESS profile',
    async (route) => {
      const h = harness({
        macos: true,
        cisco: true,
        settings: { activeProfileId: null, macRoutes: [{ path: '/Applications/Test.app', route }] },
      });
      const get = vi.spyOn(h.profiles, 'get');
      const start = vi.spyOn(h.vless, 'start');
      const result = await h.manager.connect();
      expect(result.ok && result.state.phase).toBe('on');
      expect(get).not.toHaveBeenCalled();
      expect(start.mock.calls[0][0]).toEqual({ kind: 'sandbox' });
      await h.manager.disconnect();
      expect(h.vless.isRunning()).toBe(false);
      await h.manager.close();
    },
  );
  it('does not silently replace a missing VLESS profile with direct access', async () => {
    const h = harness({
      macos: true,
      settings: { activeProfileId: null, macRoutes: [{ path: '/Applications/Test.app', route: 'vless' }] },
    });
    expect((await h.manager.connect()).ok).toBe(false);
    expect(h.vless.calls).toHaveLength(0);
    await h.manager.close();
  });
  it('routes Mac bundles to the verified Cisco tunnel without Windows firewall rules', async () => {
    const path = '/Applications/Work.app';
    const routes = [{ path, route: 'cisco' }];
    const h = harness({ macos: true, cisco: true });
    expect((await h.manager.applyRoutes(routes, () => true)).ok).toBe(true);
    expect(parseVpnSettings(h.settings()).macRoutes).toEqual(routes);
    expect((await h.manager.setKillSwitch(true)).ok).toBe(false);
    expect((await h.manager.connect()).ok).toBe(true);
    expect(h.vless.calls[0].rules).toMatchObject({
      macos: true,
      routingMode: 'selected',
      ciscoApps: [path],
      ciscoAdapter: 'utun4',
      ciscoAddress: '10.1.2.3',
    });
    expect(h.ciscoGuard.apply).not.toHaveBeenCalled();
    await h.manager.close();
  });
  it('refuses to start Mac Cisco routes without a verified adapter', async () => {
    const h = harness({ macos: true, settings: { macRoutes: [{ path: '/Applications/Work.app', route: 'cisco' }] } });
    await h.manager.connect();
    expect(await h.manager.getState()).toMatchObject({ phase: 'error', detail: expect.stringContaining('Cisco') });
    expect(h.vless.calls).toHaveLength(0);
    await h.manager.close();
  });
  it('keeps the Mac filter after a failed probe until explicit disconnect', async () => {
    const h = harness({ macos: true });
    expect((await h.manager.setKillSwitch(true)).ok).toBe(true);
    expect(parseVpnSettings(h.settings()).macKillSwitch).toBe(true);
    const rules = [{ path: '/Applications/Foo.app', route: 'direct' }];
    expect((await h.manager.applyRoutes(rules, () => true)).ok).toBe(false);
    expect((await h.manager.connect()).ok).toBe(true);
    expect(h.vless.calls[0].rules.macKillSwitch).toBe(true);
    h.vless.probeResult = false;
    await h.manager.recheck('test');
    expect(await h.manager.getState()).toMatchObject({ phase: 'blocked', killSwitchActive: true });
    expect(h.vless.isRunning()).toBe(true);
    expect((await h.manager.setKillSwitch(false)).ok).toBe(false);
    expect((await h.manager.connect()).ok).toBe(false);
    await h.manager.disconnect();
    expect(h.vless.isRunning()).toBe(false);
    expect((await h.manager.setKillSwitch(false)).ok).toBe(true);
    expect((await h.manager.applyRoutes(rules, () => true)).ok).toBe(true);
    expect((await h.manager.setKillSwitch(true)).ok).toBe(false);
    await h.manager.close();
  });
  it('prevents a browser proxy from hiding the origin of Mac sandbox traffic', async () => {
    let proxy = true;
    const h = harness({
      macos: true,
      browserProxyActive: () => proxy,
      settings: { macRoutes: [{ path: '/Applications/Firefox.app', route: 'block' }] },
    });
    expect(await h.manager.connect()).toMatchObject({ ok: false, message: expect.stringContaining('zapret') });
    expect(h.vless.calls).toHaveLength(0);
    proxy = false;
    expect((await h.manager.connect()).ok).toBe(true);
    expect(h.manager.macSandboxActive).toBe(true);
    expect(h.vless.calls[0].rules).toMatchObject({
      routingMode: 'selected',
      selectedApps: [],
      blockedApps: ['/Applications/Firefox.app'],
    });
    await h.manager.disconnect();
    expect(h.manager.macSandboxActive).toBe(false);
    await h.manager.applyRoutes([], () => true);
    proxy = true;
    expect((await h.manager.connect()).ok).toBe(true);
    expect(h.manager.macSandboxActive).toBe(false);
    await h.manager.close();
  });

  it('requires review of missing Mac bundles before starting', async () => {
    const path = '/Applications/Missing.app';
    const h = harness({ macos: true, missing: [path], settings: { macRoutes: [{ path, route: 'vless' }] } });
    expect((await h.manager.connect()).ok).toBe(false);
    expect(h.vless.calls).toHaveLength(0);
    await h.manager.close();
  });
  it('reports macOS in the state and sends the engine whole-machine rules without per-program lists', async () => {
    const h = harness({ macos: true, settings });
    const result = await h.manager.connect();
    expect(result.ok && result.state).toMatchObject({ phase: 'on', macos: true, supported: true });
    expect(h.vless.calls[0].rules).toEqual({
      bypassApps: [],
      blockedApps: [],
      routingMode: 'all',
      selectedApps: [],
      macos: true,
    });
    // Never Windows firewall or kill-switch machinery, whatever the saved settings say.
    expect(h.killSwitch.apply).not.toHaveBeenCalled();
    expect(h.firewall.apply).not.toHaveBeenCalled();
    await h.manager.close();
  });

  it('does not start AmneziaWG', async () => {
    const h = harness({ macos: true, settings: { activeProfileId: 'vpn-awg00000001' } });
    const result = await h.manager.connect();
    expect(!result.ok && result.message).toContain('AmneziaWG на macOS');
    expect(h.awg.calls).toHaveLength(0);
    expect((await h.manager.getState()).phase).toBe('off');
  });

  it('stops the engine and waits for the user when the engine exits by itself, instead of asking for a password again', async () => {
    const h = harness({ macos: true, settings: { macRoutes: [{ path: '/Applications/Test.app', route: 'block' }] } });
    await h.manager.connect();
    h.vless.crash();
    await vi.waitFor(async () => expect((await h.manager.getState()).phase).toBe('error'));
    expect((await h.manager.getState()).detail).toContain('Подключите его заново');
    expect((await h.manager.getState()).detail).toContain('запреты отключены');
    expect(h.manager.macSandboxActive).toBe(false);
    expect(h.vless.stopped).toBeGreaterThan(0);
    expect(h.vless.calls).toHaveLength(1);
    // A later network change must not start it again either.
    await h.manager.recheck('смена сети');
    expect(h.vless.calls).toHaveLength(1);
    expect((await h.manager.getState()).phase).toBe('error');
    await h.manager.close();
  });

  it('can be connected again by the user after such a stop', async () => {
    const h = harness({ macos: true });
    await h.manager.connect();
    h.vless.crash();
    await vi.waitFor(async () => expect((await h.manager.getState()).phase).toBe('error'));
    const again = await h.manager.connect();
    expect(again.ok && again.state.phase).toBe('on');
    await h.manager.close();
  });
});

describe('VpnManager', () => {
  it('does not start Windows cleanup commands on macOS', async () => {
    const h = harness({ supported: false });
    await h.manager.initialize();
    await h.manager.close();
    expect(h.vless.stopped).toBe(0);
    expect(h.awg.stopped).toBe(0);
    expect(h.firewall.clear).not.toHaveBeenCalled();
  });
  it('does not open isolation without an assignment or when the builtin VPN is running', async () => {
    const h = harness({ cisco: true });
    expect(await h.manager.ciscoIsolation(true)).toMatchObject({ enabled: false, active: false });
    await h.manager.connect();
    expect(await h.manager.ciscoIsolation(true)).toMatchObject({ enabled: false, active: false });
    await h.manager.close();
  });
  it('saves one route per program, reconnects the TUN and closes Cisco on a drop', async () => {
    const h = harness({ cisco: true });
    await h.manager.connect();
    const rules = ['cisco', 'vless', 'zapret', 'direct'].map((route) => ({ route, path: 'C:\\' + route + '.exe' }));
    const result = await h.manager.applyRoutes(rules, () => true);
    expect(result.ok && result.state.appRoutes).toEqual(expect.arrayContaining(rules));
    expect(h.vless.calls[1].rules).toMatchObject({
      ciscoApps: ['C:\\cisco.exe'],
      ciscoAdapter: 'Cisco 1',
      selectedApps: ['C:\\vless.exe'],
      bypassApps: ['C:\\direct.exe', 'C:\\zapret.exe'],
    });
    expect(h.ciscoGuard.apply).toHaveBeenLastCalledWith(
      ['C:\\cisco.exe'],
      expect.arrayContaining(['10.1.2.3', '172.19.0.1/30']),
    );
    await h.manager.refreshCisco({ installed: true, connected: false, addresses: [] });
    expect(h.ciscoGuard.apply).toHaveBeenLastCalledWith(['C:\\cisco.exe'], []);
    expect((await h.manager.addApp('selected', 'C:\\cisco.exe')).ok).toBe(false);
    await h.manager.applyRoutes([], () => false);
    expect(h.ciscoGuard.clear).toHaveBeenCalled();
    expect(h.vless.isRunning()).toBe(false);
    expect(h.settings()).toMatchObject({ routingMode: 'selected', selectedApps: [] });
    await h.manager.close();
  });
  it('stops full-tunnel VLESS for Cisco-only routing and requires an explicit selection to restart', async () => {
    const h = harness({ cisco: true });
    await h.manager.connect();
    const result = await h.manager.applyRoutes([{ path: 'C:\\work.exe', route: 'cisco' }], () => true);
    expect(result).toMatchObject({ ok: true, state: { phase: 'off', settings: { routingMode: 'selected' } } });
    expect(h.ciscoGuard.apply).toHaveBeenLastCalledWith(['C:\\work.exe'], ['10.1.2.3']);
    expect((await h.manager.connect()).ok).toBe(false);
    expect(h.vless.calls).toHaveLength(1);
    expect(h.vless.isRunning()).toBe(false);
    await h.manager.close();
  });
  it('preserves all mode when editing only a direct exception', async () => {
    const h = harness();
    await h.manager.connect();
    await h.manager.applyRoutes([{ path: 'C:\\direct.exe', route: 'direct' }], () => true);
    expect(h.vless.calls[1].rules).toMatchObject({ routingMode: 'all', bypassApps: ['C:\\direct.exe'] });
    await h.manager.close();
  });
  it('blocks offline Cisco, persists the assignment and restores the guard on failure', async () => {
    const h = harness();
    const rule = { path: 'C:\\work.exe', route: 'cisco' };
    expect((await h.manager.applyRoutes([rule], () => true)).ok).toBe(true);
    expect(h.ciscoGuard.apply).toHaveBeenCalledWith([rule.path], []);
    h.killSwitch.apply.mockRejectedValueOnce(new Error('firewall'));
    expect((await h.manager.applyRoutes([{ ...rule, route: 'vless' }], () => false)).ok).toBe(false);
    expect(h.settings().ciscoApps).toEqual([rule.path]);
    expect(h.ciscoGuard.apply).toHaveBeenCalledTimes(2);
  });
  it('refuses unknown, duplicate, malformed and blocked route assignments', async () => {
    const h = harness({ settings: { blockedApps: ['C:\\blocked.exe'] } });
    const r = { path: 'C:\\test.exe', route: 'direct' };
    expect((await h.manager.applyRoutes([r], () => false)).ok).toBe(false);
    for (const input of [
      [r, { ...r, path: 'c:\\Test.exe' }],
      [{ ...r, route: 'constructor' }],
      [null],
      [{ ...r, path: 'C:\\blocked.exe' }],
    ]) {
      expect((await h.manager.applyRoutes(input, () => true)).ok).toBe(false);
    }
    expect(h.settings().bypassApps).toEqual([]);
  });
  it('connects, applies the program rules and disconnects', async () => {
    const h = harness({ settings: { bypassApps: ['C:\\a.exe'], blockedApps: ['C:\\b.exe'] } });
    const result = await h.manager.connect();
    expect(result.ok && result.state.phase).toBe('on');
    expect(h.vless.calls[0].rules).toEqual({
      bypassApps: ['C:\\a.exe'],
      blockedApps: ['C:\\b.exe'],
      routingMode: 'all',
      selectedApps: [],
      strictDns: false,
    });
    expect(h.states.map((state) => state.phase)).toEqual(['starting', 'on']);
    const off = await h.manager.disconnect();
    expect(off.ok && off.state.phase).toBe('off');
    expect(h.vless.stopped).toBe(1);
    expect(h.firewall.clear).toHaveBeenCalled();
  });

  it('refuses to connect while experimental mode is off, on other platforms, without a profile or engine', async () => {
    expect((await harness({ settings: { experimental: false } }).manager.connect()).ok).toBe(false);
    expect((await harness({ supported: false }).manager.connect()).ok).toBe(false);
    expect((await harness({ settings: { activeProfileId: null } }).manager.connect()).ok).toBe(false);
    const missing = await harness({ installed: false }).manager.connect();
    expect(!missing.ok && missing.message).toContain('не установлен');
  });

  it('reports a start failure as an error state and leaves nothing running', async () => {
    const h = harness({ settings: { blockWithFirewall: true, blockedApps: ['C:\\b.exe'] } });
    h.vless.startError = new Error('Конфигурация не прошла проверку движка');
    const result = await h.manager.connect();
    expect(result.ok && result.state).toMatchObject({
      phase: 'error',
      detail: 'Конфигурация не прошла проверку движка',
    });
    expect(h.vless.stopped).toBe(1);
    expect(h.firewall.apply).toHaveBeenCalledWith(['C:\\b.exe']);
    expect(h.firewall.clear).toHaveBeenCalled();
    h.vless.startError = null;
    expect((await h.manager.connect()).ok).toBe(true); // an error state can be retried
  });

  it('uses firewall rules only when enabled and there is something to block', async () => {
    const off = harness({ settings: { blockedApps: ['C:\\b.exe'] } });
    await off.manager.connect();
    expect(off.firewall.apply).not.toHaveBeenCalled();
    const empty = harness({ settings: { blockWithFirewall: true } });
    await empty.manager.connect();
    expect(empty.firewall.apply).not.toHaveBeenCalled();
  });

  it('does not start the engine when the firewall rules cannot be added', async () => {
    const h = harness({ settings: { blockWithFirewall: true, blockedApps: ['C:\\b.exe'] } });
    h.firewall.apply.mockRejectedValueOnce(new Error('Нужны права администратора'));
    const result = await h.manager.connect();
    expect(result.ok && result.state.phase).toBe('error');
    expect(h.vless.calls).toHaveLength(0);
  });

  it('does not pass program rules to an AmneziaWG profile and says so', async () => {
    const h = harness({ settings: { activeProfileId: 'vpn-awg00000001', bypassApps: ['C:\\a.exe'] } });
    const result = await h.manager.connect();
    expect(h.awg.calls[0].rules).toEqual({ bypassApps: [], blockedApps: [], routingMode: 'all', selectedApps: [] });
    expect(result.ok && result.state.detail).toContain('не применяются');
  });

  it('adds programs from the dialog to one list at a time and removes them', async () => {
    const h = harness({ picks: ['c:/Games/Game.exe', 'C:\\Games\\game.exe', 'notepad.exe', null] });
    await h.manager.addApp('bypass');
    expect(h.settings().bypassApps).toEqual(['C:\\Games\\Game.exe']);
    await h.manager.addApp('blocked'); // same program moves to the other list
    expect(h.settings().bypassApps).toEqual([]);
    expect(h.settings().blockedApps).toEqual(['C:\\Games\\game.exe']);
    const invalid = await h.manager.addApp('bypass');
    expect(invalid.ok).toBe(false);
    const cancelled = await h.manager.addApp('bypass');
    expect(!cancelled.ok && cancelled.message).toBe('');
    await h.manager.removeApp('blocked', 'C:\\GAMES\\GAME.EXE');
    expect(h.settings().blockedApps).toEqual([]);
    expect((await h.manager.addApp('other' as never)).ok).toBe(false);
  });

  it('keeps the profile and the experimental switch while connected', async () => {
    const h = harness();
    await h.manager.connect();
    expect((await h.manager.setExperimental(false)).ok).toBe(false);
    expect((await h.manager.removeProfile('vpn-vless000001')).ok).toBe(false);
    expect((await h.manager.selectProfile('vpn-awg00000001')).ok).toBe(false);
    await h.manager.disconnect();
    expect((await h.manager.selectProfile('vpn-awg00000001')).ok).toBe(true);
    expect(h.settings().activeProfileId).toBe('vpn-awg00000001');
  });

  it('killNow() kills every engine without waiting and leaves the kill-switch rules alone', async () => {
    const h = harness();
    await h.manager.connect();
    h.manager.killNow();
    expect(h.vless.killed).toBe(1);
    expect(h.awg.killed).toBe(1);
    expect(h.killSwitch.clear).not.toHaveBeenCalled();
    await h.manager.close();
  });

  it('close() stops engines, cleans up and removes firewall rules', async () => {
    const h = harness();
    await h.manager.connect();
    await h.manager.close();
    expect(h.vless.stopped).toBeGreaterThan(0);
    expect(h.firewall.clear).toHaveBeenCalled();
  });

  it('opens the installed Cisco UI without claiming an active tunnel or changing sandbox rules', async () => {
    const h = harness({ cisco: true });
    const result = await h.manager.openCisco();
    expect(result).toMatchObject({ ok: true, state: { ciscoInstalled: true, phase: 'off' } });
    expect(h.killSwitch.clear).not.toHaveBeenCalled();
    expect((await harness().manager.openCisco()).ok).toBe(false);
    const blocked = harness({ cisco: true, killSwitchActive: true });
    await blocked.manager.initialize();
    expect((await blocked.manager.openCisco()).ok).toBe(true);
    expect(blocked.cisco.open).toHaveBeenCalled();
    expect(blocked.killSwitch.clear).not.toHaveBeenCalled();
    await h.manager.connect();
    expect((await h.manager.openCisco()).ok).toBe(false);
    expect(h.cisco.open).toHaveBeenCalledTimes(1);
    await h.manager.disconnect();
  });
  it('keeps an existing selection and replaces a removed server on subscription refresh', async () => {
    const other = harness({ settings: { activeProfileId: 'vpn-awg00000001' } });
    expect(await other.manager.refreshSubscription('old')).toMatchObject({ ok: true, added: 2, skipped: 1 });
    expect(other.settings().activeProfileId).toBe('vpn-awg00000001');
    const h = harness({ settings: { activeProfileId: 'old' } });
    await h.manager.refreshSubscription('old');
    expect(h.settings().activeProfileId).toBe('vpn-vless000001');
    await h.manager.connect();
    expect((await h.manager.refreshSubscription('old')).ok).toBe(false);
    expect(h.profiles.refreshSubscription).toHaveBeenCalledTimes(1);
    expect((await h.manager.importProfile('vless://x')).ok).toBe(false);
    await h.manager.disconnect();
  });
  it('limits pasted data by UTF-8 bytes', async () => {
    expect((await harness().manager.importProfile('vless://' + 'я'.repeat(524288))).ok).toBe(false);
  });

  it('sets the first imported profile as active', async () => {
    const h = harness({ settings: { activeProfileId: null } });
    await h.manager.importProfile('vless://x');
    expect(h.settings().activeProfileId).toBe('vpn-vless000001');
    expect((await h.manager.importProfile('junk')).ok).toBe(false);
  });
});

describe('VpnManager kill switch and watchdog', () => {
  const selected = {
    routingMode: 'selected' as const,
    selectedApps: ['C:\\Apps\\Chat.exe'],
    killSwitch: true,
  };
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const phase = (h: ReturnType<typeof harness>) => h.states.at(-1)?.phase;

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stops Mac Sandbox when Cisco disappears even while VLESS responds', async () => {
    const h = harness({
      macos: true,
      cisco: true,
      settings: { macRoutes: [{ path: '/Applications/Work.app', route: 'cisco' }] },
    });
    await h.manager.connect();
    expect(phase(h)).toBe('on');
    h.overrides.cisco = false;
    await tick(1000);
    expect(phase(h)).toBe('error');
    expect(h.vless.isRunning()).toBe(false);
    expect(h.ciscoGuard.apply).not.toHaveBeenCalled();
    await h.manager.close();
  });

  it('protects the ChatGPT helper from the same package and leaves unrelated executables alone', () => {
    const chat = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3.4_x64__example\\app\\ChatGPT.exe';
    const helper = chat.replace('ChatGPT.exe', 'resources\\codex.exe');
    expect(sandboxPrograms([chat], () => true)).toEqual([chat, helper]);
    expect(sandboxPrograms([chat, helper], () => true)).toEqual([chat, helper]);
    expect(sandboxPrograms([chat], () => false)).toEqual([chat]);
    expect(sandboxPrograms(['C:\\Games\\ChatGPT.exe'], () => true)).toEqual(['C:\\Games\\ChatGPT.exe']);
  });
  it('protects a batch before restarting an active tunnel and keeps the new selections on failure', async () => {
    const h = harness();
    const apps = ['C:\\Apps\\Chat.exe', 'D:\\Games\\Game.exe'];
    await h.manager.connect();
    expect((await h.manager.applySandbox(apps, () => false)).ok).toBe(false);
    expect(h.vless.stopped).toBe(0);
    expect(h.killSwitch.apply).not.toHaveBeenCalled();
    const result = await h.manager.applySandbox(apps, () => true);
    expect(result).toMatchObject({ ok: true, state: { phase: 'on', killSwitchActive: true } });
    expect(h.killSwitch.apply.mock.calls[0]).toEqual([apps, [], { strictDns: true }]);
    expect(h.killSwitch.clear).not.toHaveBeenCalled();
    expect(h.vless.calls[1].rules).toMatchObject({ routingMode: 'selected', selectedApps: apps });
    h.vless.startError = new Error('vpn error');
    const failed = await h.manager.applySandbox([apps[1]], () => false);
    expect(failed).toMatchObject({ ok: true, state: { phase: 'blocked', killSwitchActive: true } });
    expect(h.settings().selectedApps).toEqual([apps[1]]);
    expect(h.rulesInstalled.value).toBe(true);
    await h.manager.close();
  });
  it('stops the VPN after clearing the final live selection until all mode is explicitly selected', async () => {
    const h = harness({ settings: selected });
    await h.manager.connect();
    expect(await h.manager.applySandbox([], () => false)).toMatchObject({
      ok: true,
      state: { phase: 'off', killSwitchActive: false },
    });
    expect(h.vless.calls).toHaveLength(1);
    expect(h.settings()).toMatchObject({ routingMode: 'selected', selectedApps: [] });
    expect((await h.manager.connect()).ok).toBe(false);
    await h.manager.setRoutingMode('all');
    await h.manager.connect();
    expect(h.vless.calls[1].rules).toMatchObject({ routingMode: 'all', selectedApps: [] });
    await h.manager.close();
  });
  it('keeps the active tunnel if Windows rejects a live selection', async () => {
    const h = harness();
    await h.manager.connect();
    h.killSwitch.apply.mockRejectedValueOnce(new Error('firewall off'));
    expect((await h.manager.applySandbox(selected.selectedApps, () => true)).ok).toBe(false);
    expect(h.vless.isRunning()).toBe(true);
    expect(h.settings().routingMode).toBe('all');
    await h.manager.close();
  });

  it('installs the rules before the engine starts and gives it the selected programs', async () => {
    const h = harness({ settings: selected });
    const order: string[] = [];
    h.killSwitch.apply.mockImplementationOnce(async () => void order.push('rules'));
    const start = h.vless.start.bind(h.vless);
    h.vless.start = async (profile, rules) => {
      order.push('engine');
      await start(profile, rules);
    };
    const result = await h.manager.connect();
    expect(order).toEqual(['rules', 'engine']);
    expect(h.killSwitch.apply).toHaveBeenCalledWith(
      ['C:\\Apps\\Chat.exe'],
      ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
      { strictDns: true },
    );
    expect(h.vless.calls[0].rules).toMatchObject({ routingMode: 'selected', selectedApps: ['C:\\Apps\\Chat.exe'] });
    expect(result.ok && result.state).toMatchObject({ phase: 'on', killSwitchActive: true });
  });

  it('uses the tunnel addresses of an AmneziaWG profile', async () => {
    const h = harness({ settings: { ...selected, activeProfileId: 'vpn-awg00000001' } });
    await h.manager.connect();
    expect(h.killSwitch.apply).toHaveBeenCalledWith(['C:\\Apps\\Chat.exe'], ['10.8.1.2/32'], { strictDns: true });
  });

  it('installs no rules in the all-traffic mode or with the switch off, and refuses an empty selection', async () => {
    for (const settings of [{}, { ...selected, killSwitch: false }]) {
      const h = harness({ settings });
      await h.manager.connect();
      expect(h.killSwitch.apply).not.toHaveBeenCalled();
      h.vless.crash();
      expect(h.killSwitch.requestClose).not.toHaveBeenCalled();
      await h.manager.close();
    }
    const empty = await harness({ settings: { routingMode: 'selected' } }).manager.connect();
    expect(!empty.ok && empty.message).toContain('Добавьте программы');
  });

  it('keeps protection on both first connection failure and retry', async () => {
    const fresh = harness({ settings: selected });
    fresh.vless.startError = new Error('Движок VPN завершился до подтверждения запуска.');
    const failed = await fresh.manager.connect();
    expect(failed.ok && failed.state.phase).toBe('blocked');
    expect(fresh.rulesInstalled.value).toBe(true);

    const restarted = harness({ settings: selected, killSwitchActive: true });
    await restarted.manager.initialize();
    restarted.vless.startError = new Error('Сервер недоступен.');
    const again = await restarted.manager.connect();
    expect(again.ok && again.state).toMatchObject({ phase: 'blocked', killSwitchActive: true });
    expect(restarted.rulesInstalled.value).toBe(true);
  });

  it('keeps the rules when the engine dies and reconnects with a growing delay', async () => {
    const h = harness({ settings: selected });
    await h.manager.connect();
    h.vless.startError = new Error('нет сети');
    h.vless.crash();
    await tick(0);
    expect(phase(h)).toBe('reconnecting');
    expect(h.rulesInstalled.value).toBe(true);
    expect(h.killSwitch.clear).not.toHaveBeenCalled();
    expect(h.killSwitch.requestClose).toHaveBeenCalledWith(selected.selectedApps);
    expect(h.states.at(-1)?.killSwitchActive).toBe(true);
    await tick(100); // attempt 1 fails
    expect(h.vless.calls).toHaveLength(2);
    await tick(150); // the next one is not due yet (200 ms)
    expect(h.vless.calls).toHaveLength(2);
    expect(phase(h)).toBe('reconnecting');
    h.vless.startError = null;
    await tick(100);
    expect(h.vless.calls).toHaveLength(3);
    expect(h.killSwitch.requestClose).toHaveBeenCalledTimes(1);
    expect(phase(h)).toBe('on');
    expect(h.rulesInstalled.value).toBe(true);
    await h.manager.disconnect();
  });

  it('reconnects when the tunnel stops carrying traffic although the engine is alive', async () => {
    const h = harness({ settings: selected });
    h.killSwitch.requestClose.mockRejectedValueOnce(new Error('PowerShell unavailable'));
    await h.manager.connect();
    h.vless.probeResult = false;
    await tick(1000); // the first failed probe is not enough
    expect(h.killSwitch.requestClose).not.toHaveBeenCalled();
    expect(phase(h)).toBe('on');
    await tick(1000);
    expect(phase(h)).toBe('reconnecting');
    expect(h.killSwitch.requestClose).toHaveBeenCalledWith(selected.selectedApps);
    expect(h.rulesInstalled.value).toBe(true);
    h.vless.probeResult = true;
    await tick(100);
    expect(phase(h)).toBe('on');
    expect(h.vless.calls).toHaveLength(2);
    await h.manager.disconnect();
  });

  it('forgets a single failed probe after a good one', async () => {
    const h = harness({ settings: selected });
    await h.manager.connect();
    h.vless.probeResult = false;
    await tick(1000);
    h.vless.probeResult = true;
    await tick(1000);
    h.vless.probeResult = false;
    await tick(1000);
    expect(phase(h)).toBe('on');
    await h.manager.disconnect();
    expect(h.killSwitch.requestClose).not.toHaveBeenCalled();
  });

  it('keeps rules on disconnect and stops reconnecting', async () => {
    const h = harness({ settings: selected });
    await h.manager.connect();
    h.vless.startError = new Error('нет сети');
    h.vless.crash();
    await tick(0);
    const off = await h.manager.disconnect();
    expect(off.ok && off.state).toMatchObject({ phase: 'blocked', killSwitchActive: true });
    expect(h.rulesInstalled.value).toBe(true);
    const attempts = h.vless.calls.length;
    await tick(5000);
    expect(h.vless.calls).toHaveLength(attempts);
  });

  it('keeps the programs blocked and says so when the rules cannot be removed', async () => {
    const h = harness({ settings: selected });
    await h.manager.connect();
    h.killSwitch.clear.mockRejectedValueOnce(new Error('powershell'));
    const result = await h.manager.disconnect();
    expect(result.ok && result.state).toMatchObject({ phase: 'blocked', killSwitchActive: true });
    expect((await h.manager.disconnect(true)).ok).toBe(false);
    expect(h.rulesInstalled.value).toBe(true);
    const retry = await h.manager.disconnect(true);
    expect(retry.ok && retry.state.phase).toBe('off');
  });

  describe('strict DNS', () => {
    const strictOf = (call: readonly unknown[] | undefined) =>
      (call?.[2] as { strictDns: boolean } | undefined)?.strictDns;

    it('is on by default with the sandbox, and off when the user switched it off', async () => {
      const on = harness({ settings: selected });
      await on.manager.connect();
      expect(strictOf(on.killSwitch.apply.mock.calls.at(-1))).toBe(true);
      expect(on.vless.calls[0].rules).toMatchObject({ strictDns: true });
      expect(on.journal.join('\n')).toContain('Строгая защита DNS');
      await on.manager.disconnect();

      const off = harness({ settings: { ...selected, strictDns: false } });
      await off.manager.connect();
      expect(strictOf(off.killSwitch.apply.mock.calls.at(-1))).toBe(false);
      expect(off.vless.calls[0].rules).toMatchObject({ strictDns: false });
      expect(off.journal.join('\n')).not.toContain('Строгая защита DNS');
      await off.manager.disconnect();
    });

    it('has nothing to protect without the kill switch or in the all-traffic mode', async () => {
      for (const settings of [{}, { ...selected, killSwitch: false }]) {
        const h = harness({ settings });
        await h.manager.connect();
        expect(h.vless.calls[0].rules).toMatchObject({ strictDns: false });
        await h.manager.disconnect();
      }
    });

    it('stays in force while the tunnel is down and the engine is being restored', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.vless.startError = new Error('нет сети');
      h.vless.crash();
      await tick(0);
      expect(phase(h)).toBe('reconnecting');
      // the rules were made once, with the connection, and nothing took them away at the drop
      expect(h.rulesInstalled.value).toBe(true);
      expect(h.killSwitch.clear).not.toHaveBeenCalled();
      expect(h.killSwitch.apply).toHaveBeenCalledTimes(1);
      expect(h.killSwitch.clearDns).not.toHaveBeenCalled();
      h.vless.startError = null;
      await tick(400);
      expect(phase(h)).toBe('on');
      expect(h.killSwitch.clear).not.toHaveBeenCalled();
      await h.manager.disconnect();
    });

    it.each(['disconnect', 'close', 'failed start'])(
      'releases global DNS on %s and retains the program blocks',
      async (action) => {
        const h = harness({ settings: selected });
        if (action === 'failed start') h.vless.startError = new Error('offline');
        await h.manager.connect();
        if (action === 'disconnect') await h.manager.disconnect();
        if (action === 'close') await h.manager.close();
        expect(h.killSwitch.clearDns).toHaveBeenCalledOnce();
        expect(h.rulesInstalled.value).toBe(true);
        expect(h.killSwitch.clear).not.toHaveBeenCalled();
      },
    );

    it('reports DNS cleanup failures without deleting per-program rules', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.killSwitch.clearDns.mockRejectedValueOnce(new Error('denied'));
      expect(await h.manager.disconnect()).toMatchObject({ ok: false, message: expect.stringContaining('DNS') });
      expect(h.rulesInstalled.value).toBe(true);
      await h.manager.close();
      expect(h.killSwitch.clearDns).toHaveBeenCalledTimes(2);
    });

    it('restores only program blocks after the app died', async () => {
      const first = harness({ settings: selected });
      await first.manager.connect();
      await first.manager.close();
      const next = harness({ settings: selected, killSwitchActive: false });
      await next.manager.initialize();
      expect(next.killSwitch.apply).toHaveBeenCalledWith(selected.selectedApps, [], { strictDns: false });
      expect(await next.manager.getState()).toMatchObject({ phase: 'blocked', killSwitchActive: true });
    });

    it('is put back with the other rules when they vanish while the app runs', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.rulesInstalled.value = false;
      await h.manager.recheck('пробуждение');
      expect(strictOf(h.killSwitch.apply.mock.calls.at(-1))).toBe(true);
      await h.manager.disconnect();
    });

    it('goes away only with the explicit unblock', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      await h.manager.disconnect();
      expect(h.rulesInstalled.value).toBe(true);
      const result = await h.manager.disconnect(true);
      expect(result.ok && result.state).toMatchObject({ phase: 'off', killSwitchActive: false });
      expect(h.rulesInstalled.value).toBe(false);
    });

    it('can be switched while no tunnel is up: the rules are made again, and not while connected', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      expect((await h.manager.setStrictDns(false)).ok).toBe(false);
      await h.manager.disconnect();
      const callsBefore = h.killSwitch.apply.mock.calls.length;
      const result = await h.manager.setStrictDns(false);
      expect(result.ok).toBe(true);
      expect(h.settings().strictDns).toBe(false);
      expect(h.killSwitch.apply.mock.calls).toHaveLength(callsBefore + 1);
      expect(strictOf(h.killSwitch.apply.mock.calls.at(-1))).toBe(false);
      expect(h.rulesInstalled.value).toBe(true);
      expect((await h.manager.setStrictDns(true)).ok).toBe(true);
      expect(strictOf(h.killSwitch.apply.mock.calls.at(-1))).toBe(false);
      await h.manager.connect();
      expect(strictOf(h.killSwitch.apply.mock.calls.at(-1))).toBe(true);
      await h.manager.disconnect();
    });
  });

  it('survives closing the app: rules stay, and the next start offers reconnect or unblock', async () => {
    const first = harness({ settings: selected });
    await first.manager.connect();
    await first.manager.close();
    expect(first.rulesInstalled.value).toBe(true);

    const next = harness({ settings: selected, killSwitchActive: first.rulesInstalled.value });
    await next.manager.initialize();
    const state = await next.manager.getState();
    expect(state).toMatchObject({ phase: 'blocked', killSwitchActive: true });
    expect(state.detail).toContain('заблокирован');

    const back = await next.manager.connect(); // "Переподключить"
    expect(back.ok && back.state.phase).toBe('on');
    await next.manager.disconnect();

    const other = harness({ settings: selected, killSwitchActive: true });
    await other.manager.initialize();
    const unblocked = await other.manager.disconnect(true); // "Снять блокировку"
    expect(unblocked.ok && unblocked.state).toMatchObject({ phase: 'off', killSwitchActive: false });
    expect(other.rulesInstalled.value).toBe(false);
    expect(other.settings()).toMatchObject({ routingMode: 'selected', selectedApps: [] });
  });

  it('restores missing kill-switch rules at start instead of leaving the selected programs online', async () => {
    const h = harness({ settings: selected, killSwitchActive: false });
    await h.manager.initialize();
    expect(h.killSwitch.apply).toHaveBeenCalledWith(selected.selectedApps, [], { strictDns: false });
    expect(h.rulesInstalled.value).toBe(true);
    expect(await h.manager.getState()).toMatchObject({ phase: 'blocked', killSwitchActive: true });
  });

  it('treats a failed rule query like missing rules and keeps the programs blocked', async () => {
    const h = harness({ settings: selected, killSwitchActive: true });
    h.killSwitch.isActive.mockRejectedValue(new Error('powershell timeout'));
    await h.manager.initialize();
    expect(h.killSwitch.apply).toHaveBeenCalledWith(selected.selectedApps, [], { strictDns: false });
    expect(await h.manager.getState()).toMatchObject({ phase: 'blocked', killSwitchActive: true });
  });

  it('reports an error when the rules cannot be restored at start', async () => {
    const h = harness({ settings: selected, killSwitchActive: false });
    h.killSwitch.apply.mockRejectedValueOnce(new Error('Брандмауэр Windows выключен'));
    await h.manager.initialize();
    expect(await h.manager.getState()).toMatchObject({ phase: 'error', killSwitchActive: false });
    expect((await h.manager.getState()).detail).toContain('Брандмауэр Windows выключен');
  });

  describe('confirming the tunnel before saying "connected"', () => {
    it('does not report a tunnel that carries no traffic as connected', async () => {
      const h = harness({ settings: selected });
      h.vless.probeResult = false;
      const pending = h.manager.connect();
      await tick(20_000);
      const result = await pending;
      expect(result.ok && result.state).toMatchObject({ phase: 'blocked', killSwitchActive: true });
      expect(result.ok && result.state.detail).toContain('трафик');
      expect(h.vless.isRunning()).toBe(false);
      expect(h.rulesInstalled.value).toBe(true);
    });

    it('waits for a tunnel that needs a few seconds to start passing traffic', async () => {
      const h = harness({ settings: selected });
      h.vless.probeResult = false;
      const pending = h.manager.connect();
      await tick(2500);
      expect(phase(h)).toBe('starting');
      h.vless.probeResult = true;
      await tick(1000);
      const result = await pending;
      expect(result.ok && result.state.phase).toBe('on');
      await h.manager.disconnect();
    });

    it('keeps backing off while a reconnect brings up a dead tunnel', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.vless.probeResult = false;
      h.vless.crash();
      await tick(0);
      await tick(40_000);
      expect(phase(h)).toBe('reconnecting');
      h.vless.probeResult = true;
      await tick(5000);
      expect(phase(h)).toBe('on');
      await h.manager.disconnect();
    });

    it('stops waiting when the user disconnects', async () => {
      const h = harness({ settings: selected });
      h.vless.probeResult = false;
      const pending = h.manager.connect();
      await tick(1500);
      const off = h.manager.disconnect();
      await tick(100);
      await Promise.all([pending, off]);
      expect(phase(h)).toBe('blocked');
      expect(h.vless.isRunning()).toBe(false);
    });
  });

  describe('journal', () => {
    it('explains state changes, the reason for a reconnect and every rule change', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.vless.startError = new Error('нет сети');
      h.vless.crash();
      await tick(0);
      h.vless.startError = null;
      await tick(100);
      await h.manager.disconnect();
      await h.manager.disconnect(true);
      const text = h.journal.join('\n');
      expect(text).toContain('Состояние VPN: off → starting');
      expect(text).toContain('Правила kill switch применены: 1 программ (Chat.exe)');
      expect(text).toContain('starting → on');
      expect(text).toContain('on → reconnecting. VPN остановился сам');
      expect(text).toContain('Просим закрыть окна программ: Chat.exe');
      expect(text).toContain('reconnecting → on');
      expect(text).toContain('on → stopping');
      expect(text).toContain('Правила kill switch сняты');
      expect(text).not.toContain('vpn.example.com');
    });

    it('names the program lists that conflict with Cisco', async () => {
      const h = harness({ settings: { ...selected, ciscoApps: ['C:\\Apps\\Chat.exe'] }, cisco: true });
      const result = await h.manager.connect();
      expect(result.ok).toBe(true);
      await h.manager.addApp('selected', 'C:\\Apps\\Chat.exe');
      expect(h.journal.join('\n')).toMatch(/Chat\.exe.*Cisco/);
      await h.manager.disconnect();
    });
  });

  describe('after sleep or a network change', () => {
    it('does not wait for repeated failed probes when the tunnel is dead after waking up', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.vless.probeResult = false;
      await h.manager.recheck('пробуждение');
      await tick(0);
      expect(phase(h)).toBe('reconnecting');
      expect(h.killSwitch.requestClose).toHaveBeenCalledWith(selected.selectedApps);
      expect(h.rulesInstalled.value).toBe(true);
      h.vless.probeResult = true;
      await tick(100);
      expect(phase(h)).toBe('on');
      await h.manager.disconnect();
    });

    it('leaves a healthy tunnel alone', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      await h.manager.recheck('смена сети');
      expect(phase(h)).toBe('on');
      expect(h.vless.calls).toHaveLength(1);
      await h.manager.disconnect();
    });

    it('reconnects when the engine is gone but its exit was never reported', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.vless.vanish();
      await h.manager.recheck('пробуждение');
      await tick(0);
      expect(phase(h)).toBe('reconnecting');
      await h.manager.disconnect();
    });

    it('retries at once instead of sitting out a long backoff', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.vless.startError = new Error('нет сети');
      h.vless.crash();
      await tick(0);
      await tick(100);
      await tick(200); // the delay is now at its longest
      expect(h.vless.calls).toHaveLength(3);
      h.vless.startError = null;
      await h.manager.recheck('сеть появилась');
      await tick(0);
      expect(h.vless.calls).toHaveLength(4);
      expect(phase(h)).toBe('on');
      await h.manager.disconnect();
    });

    it('does not run two reconnect timers when it asks for a retry', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.vless.startError = new Error('нет сети');
      h.vless.crash();
      await tick(0);
      await h.manager.recheck('смена сети');
      await h.manager.recheck('смена сети');
      await tick(0);
      const attempts = h.vless.calls.length;
      await tick(150);
      expect(h.vless.calls.length - attempts).toBeLessThanOrEqual(1);
      await h.manager.disconnect();
    });

    it('puts missing kill-switch rules back and keeps the tunnel address allowed', async () => {
      const h = harness({ settings: selected });
      await h.manager.connect();
      h.rulesInstalled.value = false;
      await h.manager.recheck('пробуждение');
      expect(h.rulesInstalled.value).toBe(true);
      expect(h.killSwitch.apply).toHaveBeenLastCalledWith(
        selected.selectedApps,
        ['172.19.0.1/30', expect.any(String)],
        { strictDns: true },
      );
      expect(phase(h)).toBe('on');
      await h.manager.disconnect();
    });

    it('reconnects after a failed first attempt once the network is back, but not after a disconnect', async () => {
      const h = harness({ settings: selected });
      h.vless.startError = new Error('нет сети');
      await h.manager.connect();
      expect(phase(h)).toBe('blocked');
      h.vless.startError = null;
      await h.manager.recheck('сеть появилась');
      expect(phase(h)).toBe('on');
      await h.manager.disconnect();
      await h.manager.recheck('сеть появилась');
      expect(phase(h)).toBe('blocked');
      expect(h.vless.calls).toHaveLength(2);
    });

    it('does nothing for a program the user never connected', async () => {
      const h = harness({ settings: selected, killSwitchActive: true });
      await h.manager.initialize();
      await h.manager.recheck('пробуждение');
      expect(phase(h)).toBe('blocked');
      expect(h.vless.calls).toHaveLength(0);
    });
  });

  const store = (version: string) => `C:\\Program Files\\WindowsApps\\Acme.Chat_${version}_x64__abc123\\Chat.exe`;

  it('follows a Store package to its new folder at start and protects the new path', async () => {
    const h = harness({
      settings: {
        ...selected,
        selectedApps: [store('1.0.0.0')],
        bypassApps: [store('1.0.0.0').replace('Chat', 'Tool')],
      },
      scan: [store('2.0.0.0'), store('2.0.0.0').replace('Chat', 'Tool')],
      missing: [store('1.0.0.0'), store('1.0.0.0').replace('Chat', 'Tool')],
    });
    await h.manager.initialize();
    expect(h.settings().selectedApps).toEqual([store('2.0.0.0')]);
    expect(h.settings().bypassApps).toEqual([store('2.0.0.0').replace('Chat', 'Tool')]);
    expect(h.killSwitch.apply).toHaveBeenCalledWith([store('2.0.0.0')], [], { strictDns: false });
  });

  it('follows a Store update that happened while the app was running before it connects', async () => {
    const h = harness({
      settings: { ...selected, selectedApps: [store('1.0.0.0')] },
      scan: [store('1.1.0.0')],
      missing: [store('1.0.0.0')],
    });
    await h.manager.connect();
    expect(h.killSwitch.apply).toHaveBeenCalledWith([store('1.1.0.0')], expect.any(Array), { strictDns: true });
    expect(h.vless.calls[0].rules.selectedApps).toEqual([store('1.1.0.0')]);
    await h.manager.disconnect();
  });

  it('moves a Store path into the kill switch and the engine rules after a recheck, without a manual reconnect', async () => {
    const h = harness({ settings: { ...selected, selectedApps: [store('1.0.0.0')] }, scan: [] });
    await h.manager.connect();
    h.overrides.scan = [store('1.1.0.0')];
    h.overrides.missing = [store('1.0.0.0')];
    await h.manager.recheck('пробуждение');
    expect(h.settings().selectedApps).toEqual([store('1.1.0.0')]);
    expect(h.killSwitch.apply).toHaveBeenLastCalledWith([store('1.1.0.0')], expect.any(Array), { strictDns: true });
    await tick(100);
    expect(phase(h)).toBe('on');
    expect(h.vless.calls.at(-1)?.rules.selectedApps).toEqual([store('1.1.0.0')]);
    await h.manager.disconnect();
  });

  it('uses the new Store path when a retry restarts the engine', async () => {
    const h = harness({ settings: { ...selected, selectedApps: [store('1.0.0.0')] }, scan: [] });
    await h.manager.connect();
    h.vless.crash();
    h.overrides.scan = [store('1.1.0.0')];
    h.overrides.missing = [store('1.0.0.0')];
    await tick(0);
    await tick(100);
    expect(phase(h)).toBe('on');
    expect(h.vless.calls.at(-1)?.rules.selectedApps).toEqual([store('1.1.0.0')]);
    expect(h.killSwitch.apply).toHaveBeenLastCalledWith([store('1.1.0.0')], expect.any(Array), { strictDns: true });
    await h.manager.disconnect();
  });

  it('returns an error result, not an exception, when the Cisco rollback fails after a failed route change', async () => {
    const h = harness({ settings: { ...selected, selectedApps: [] }, cisco: true });
    h.killSwitch.apply.mockRejectedValueOnce(new Error('netsh не ответил'));
    h.ciscoGuard.clear.mockRejectedValueOnce(new Error('брандмауэр Cisco недоступен'));
    const result = await h.manager.applyRoutes(
      [
        { path: 'C:\\Apps\\Chat.exe', route: 'vless' },
        { path: 'C:\\Apps\\Other.exe', route: 'cisco' },
      ],
      () => true,
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('Cisco');
  });

  it('keeps a missing Store path when the scan does not know a newer package', async () => {
    const h = harness({
      settings: { ...selected, selectedApps: [store('1.0.0.0')] },
      scan: [],
      missing: [store('1.0.0.0')],
    });
    await h.manager.initialize();
    expect(h.settings().selectedApps).toEqual([store('1.0.0.0')]);
  });

  it('keeps the experimental switch while blocked and prevents disabling the protection', async () => {
    const h = harness({ settings: selected, killSwitchActive: true });
    await h.manager.initialize();
    expect((await h.manager.setExperimental(false)).ok).toBe(false);
    expect((await h.manager.setRoutingMode('all')).ok).toBe(false);
    expect((await h.manager.setRoutingMode('weird' as never)).ok).toBe(false);
    expect((await h.manager.setKillSwitch(false)).ok).toBe(false);
    expect(h.settings()).toMatchObject({ routingMode: 'selected', killSwitch: true });
  });

  it('protects installed apps before connecting, including when there is no profile', async () => {
    const h = harness({ settings: { killSwitch: false, activeProfileId: null } });
    const file = 'C:\\Apps\\Chat.exe';
    const result = await h.manager.addApp('selected', file);
    expect(result.ok && result.state).toMatchObject({ phase: 'blocked', killSwitchActive: true });
    expect(h.killSwitch.apply).toHaveBeenCalledWith([file], [], { strictDns: false });
    expect(h.settings()).toMatchObject({ routingMode: 'selected', killSwitch: true, selectedApps: [file] });
    await h.manager.removeApp('selected', file);
    expect(h.rulesInstalled.value).toBe(false);
  });

  it('does not save or advertise a tile when firewall setup fails', async () => {
    const h = harness();
    h.killSwitch.apply.mockRejectedValueOnce(new Error('firewall off'));
    expect((await h.manager.addApp('selected', 'C:\\Apps\\Chat.exe')).ok).toBe(false);
    expect(h.settings().selectedApps).toEqual([]);
    expect((await h.manager.getState()).killSwitchActive).toBe(false);
  });

  it('adds programs to the selected list and moves them between lists', async () => {
    const h = harness({ picks: ['C:\\Apps\\Chat.exe', 'C:\\Apps\\Chat.exe'] });
    await h.manager.addApp('selected');
    expect(h.settings().selectedApps).toEqual(['C:\\Apps\\Chat.exe']);
    await h.manager.addApp('bypass');
    expect(h.settings().selectedApps).toEqual([]);
    expect(h.settings().bypassApps).toEqual(['C:\\Apps\\Chat.exe']);
  });
});
