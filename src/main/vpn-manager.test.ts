import { describe, expect, it, vi } from 'vitest';
import type { VpnProfileInfo, VpnProfileKind, VpnSettings, VpnState } from '../shared/contracts';
import { defaultVpnSettings } from '../shared/vpn';
import { parseAwgConfig } from '../vpn/awg';
import { parseVlessLink } from '../vpn/vless';
import { VpnManager, type VpnBackend, type VpnRules } from './vpn-manager';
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
    onExit(listener: () => void) {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    crash() {
      running = false;
      for (const listener of exits) listener();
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
    installed?: boolean;
    picks?: Array<string | null>;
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
  const states: VpnState[] = [];
  const picks = [...(overrides.picks ?? [])];
  const profiles = {
    list: async () => Object.values(stored).map((profile) => profile.info),
    get: async (id: string) => stored[id] ?? null,
    import: async (text: string) =>
      text.startsWith('vless://')
        ? { ok: true as const, info: info('vpn-vless000001', 'vless') }
        : { ok: false as const, message: 'bad' },
    remove: async (id: string) => id in stored,
  };
  const manager = new VpnManager({
    supported: overrides.supported ?? true,
    readSettings: async () => structuredClone(settings),
    writeSettings: async (next) => {
      settings = structuredClone(next);
    },
    profiles,
    backends: { vless, awg },
    firewall,
    pickProgram: async () => picks.shift() ?? null,
    pickConfigFile: async () => null,
    onState: (state) => states.push(state),
  });
  return { manager, vless, awg, firewall, states, settings: () => settings };
}

describe('VpnManager', () => {
  it('connects, applies the program rules and disconnects', async () => {
    const h = harness({ settings: { bypassApps: ['C:\\a.exe'], blockedApps: ['C:\\b.exe'] } });
    const result = await h.manager.connect();
    expect(result.ok && result.state.phase).toBe('on');
    expect(h.vless.calls[0].rules).toEqual({ bypassApps: ['C:\\a.exe'], blockedApps: ['C:\\b.exe'] });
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
    expect(h.awg.calls[0].rules).toEqual({ bypassApps: [], blockedApps: [] });
    expect(result.ok && result.state.detail).toContain('не применяются');
  });

  it('goes to the error state and clears the firewall when the engine dies', async () => {
    const h = harness();
    await h.manager.connect();
    h.firewall.clear.mockClear();
    h.vless.crash();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.states.at(-1)).toMatchObject({ phase: 'error' });
    expect(h.firewall.clear).toHaveBeenCalled();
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

  it('close() stops engines, cleans up and removes firewall rules', async () => {
    const h = harness();
    await h.manager.connect();
    await h.manager.close();
    expect(h.vless.stopped).toBeGreaterThan(0);
    expect(h.firewall.clear).toHaveBeenCalled();
  });

  it('sets the first imported profile as active', async () => {
    const h = harness({ settings: { activeProfileId: null } });
    await h.manager.importProfile('vless://x');
    expect(h.settings().activeProfileId).toBe('vpn-vless000001');
    expect((await h.manager.importProfile('junk')).ok).toBe(false);
  });
});
