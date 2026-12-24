import { describe, expect, it } from 'vitest';
import { buildSingBoxConfig, serializeSingBoxConfig, TUN_INTERFACE_NAME } from './singbox-config';
import { parseVlessLink, type VlessProfile } from './vless';

const UUID = '3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f';
const PBK = 'Zk3tQ0wXb1v9mN7sRpL2dHfYcA8uEoJ5gT4iKxVnW_M';
const link = (query: string) => {
  const parsed = parseVlessLink(`vless://${UUID}@vpn.example.com:443?${query}`);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.value;
};
const reality: VlessProfile = link(
  `security=reality&sni=www.microsoft.com&fp=chrome&pbk=${PBK}&sid=6ba85179&flow=xtls-rprx-vision`,
);

type Rule = Record<string, unknown>;
const route = (config: Record<string, unknown>) => (config.route as { rules: Rule[] }).rules;

describe('buildSingBoxConfig on macOS', () => {
  const mac = { bypassApps: ['C:\\x.exe'], blockedApps: ['C:\\y.exe'], routingMode: 'selected', macos: true } as const;

  it('limits Safari WebKit matching to the dedicated networking helper in every mode', () => {
    const root = '/System/Volumes/Preboot/Cryptexes/App/System/';
    const safari = root + 'Applications/Safari.app';
    const suffix =
      'WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.Networking.xpc/Contents/MacOS/com.apple.WebKit.Networking';
    for (const field of ['bypassApps', 'blockedApps', 'selectedApps', 'ciscoApps']) {
      const config = buildSingBoxConfig(reality, {
        macos: true,
        bypassApps: [],
        blockedApps: [],
        routingMode: field === 'selectedApps' ? 'selected' : 'all',
        [field]: [safari],
      });
      const re = (route(config).find((r) => r.process_path_regex)!.process_path_regex as string[]).map(
        (s) => new RegExp(s),
      );
      for (const prefix of [root, '/System/Cryptexes/App/System/']) {
        expect(re.some((r) => r.test(prefix + 'Library/StagedFrameworks/Safari/' + suffix))).toBe(true);
        expect(re.some((r) => r.test(prefix + 'Applications/Safari.app/Contents/MacOS/Safari'))).toBe(true);
      }
      expect(re.some((r) => r.test('/System/Library/Frameworks/' + suffix))).toBe(false);
    }
  });
  it('binds Mac Cisco apps ahead of private destinations while keeping unrelated traffic direct', () => {
    const config = buildSingBoxConfig(reality, {
      ...mac,
      blockedApps: ['/Applications/Blocked.app'],
      ciscoApps: ['/Applications/Work.app'],
      ciscoAdapter: 'utun12',
      ciscoAddress: '10.10.0.12',
    });
    expect(config.route).toMatchObject({ final: 'direct', find_process: true });
    expect(config.outbounds).toContainEqual({
      type: 'direct',
      tag: 'cisco',
      bind_interface: 'utun12',
      inet4_bind_address: '10.10.0.12',
    });
    expect(route(config)).toMatchObject([
      { action: 'reject' },
      { action: 'route', outbound: 'cisco', ip_version: 4, process_path_regex: [expect.any(String)] },
      { action: 'reject', process_path_regex: route(config)[1].process_path_regex },
      { ip_is_private: true, outbound: 'direct' },
    ]);
  });
  it.each([
    [undefined, '10.0.0.1'],
    ['en0', '10.0.0.1'],
    ['utun2 ', '10.0.0.1'],
    ['utun2', undefined],
    ['utun2', '0.0.0.0'],
    ['utun2', '::1'],
  ])('rejects Mac Cisco traffic for binding %s %s', (ciscoAdapter, ciscoAddress) => {
    const config = buildSingBoxConfig(reality, {
      ...mac,
      ciscoApps: ['/Applications/Work.app'],
      ciscoAdapter,
      ciscoAddress,
    });
    expect(route(config)[0]).toMatchObject({ action: 'reject', process_path_regex: [expect.any(String)] });
    expect(config.outbounds).toHaveLength(2);
  });
  it('matches only executables within the selected bundle, including helpers', () => {
    const path = '/Applications/Browser+ (Dev).app';
    const config = buildSingBoxConfig(reality, {
      ...mac,
      selectedApps: [path],
      blockedApps: ['/Applications/Blocked.app'],
    });
    expect(config.route).toMatchObject({ final: 'direct', find_process: true });
    expect(config.dns).toMatchObject({ final: 'dns-direct', rules: [{ action: 'reject' }, { action: 'route' }] });
    expect(route(config)[0].action).toBe('reject');
    const rule = route(config).find((r) => r.outbound === 'proxy')!;
    const re = new RegExp((rule.process_path_regex as string[])[0]);
    expect(re.test(path + '/Contents/MacOS/Browser')).toBe(true);
    expect(re.test(path + '/Contents/Frameworks/Helper.app/Contents/MacOS/Helper')).toBe(true);
    expect(re.test(path + '.app/Contents/MacOS/Browser')).toBe(false);
    expect(re.test('/Applications/Browser+ (Dev)Xapp/Contents/MacOS/Browser')).toBe(false);
    expect(config.inbounds).toMatchObject([{ strict_route: false, dns_mode: 'disabled' }]);
    expect(route(config).some((r) => r.action === 'hijack-dns')).toBe(false);
  });
  it('routes explicit exceptions directly in full tunnel mode', () => {
    const config = buildSingBoxConfig(reality, {
      ...mac,
      routingMode: 'all',
      bypassApps: ['/Users/me/Applications/Test.app'],
    });
    expect(config.route).toMatchObject({ final: 'proxy', find_process: true });
    expect(route(config)).toContainEqual(
      expect.objectContaining({ process_path_regex: expect.any(Array), outbound: 'direct' }),
    );
  });
  it('lets the system name the tunnel device and does not use strict routing', () => {
    const tun = (buildSingBoxConfig(reality, mac).inbounds as Rule[])[0];
    expect(tun).toMatchObject({ type: 'tun', auto_route: true, strict_route: false });
    expect(tun).not.toHaveProperty('interface_name');
    expect(buildSingBoxConfig(reality, { bypassApps: [], blockedApps: [] }).inbounds).toMatchObject([
      { interface_name: TUN_INTERFACE_NAME },
    ]);
  });

  it('keeps unlisted Mac apps direct when only a block remains', () => {
    const c = buildSingBoxConfig(reality, {
      macos: true,
      routingMode: 'selected',
      bypassApps: [],
      blockedApps: ['/Applications/Test.app'],
    });
    expect(c.route).toMatchObject({ final: 'direct' });
    expect(route(c)[0]).toMatchObject({ action: 'reject' });
    expect(c.inbounds).toMatchObject([{ dns_mode: 'disabled' }]);
  });
  it('ignores imported Windows executable paths', () => {
    const config = buildSingBoxConfig(reality, mac);
    expect(config.route).toMatchObject({ final: 'direct', find_process: false });
    expect(JSON.stringify(config)).not.toContain('process_path');
    expect(route(config).map((rule) => rule.action)).toEqual(['route']);
  });
});

describe('buildSingBoxConfig', () => {
  it('binds Cisco apps before private destinations and bypass, while preserving the block list', () => {
    const app = 'C:\\Work (IT)\\Chat.exe';
    const config = buildSingBoxConfig(reality, {
      blockedApps: ['C:\\Tools\\Spy.exe'],
      bypassApps: [app],
      ciscoApps: [app],
      ciscoAdapter: 'Ethernet 4',
    });
    expect(config.outbounds).toContainEqual({ type: 'direct', tag: 'cisco', bind_interface: 'Ethernet 4' });
    const rules = route(config);
    expect(rules[0].action).toBe('reject');
    expect(rules[1]).toMatchObject({ action: 'route', outbound: 'cisco' });
    const [pattern] = rules[1].process_path_regex as string[];
    const matcher = new RegExp(pattern.slice(4), 'i');
    expect(matcher.test(app.toLowerCase())).toBe(true);
    expect(matcher.test(app + '.exe')).toBe(false);
  });

  it.each(['selected', 'all'] as const)('rejects Cisco traffic without an adapter in %s mode', (routingMode) => {
    const config = buildSingBoxConfig(reality, {
      blockedApps: [],
      bypassApps: [],
      routingMode,
      ciscoApps: ['C:\\Work\\Chat.exe'],
    });
    expect(config.route).toMatchObject({ find_process: true });
    expect(route(config)[0]).toMatchObject({ action: 'reject', process_path_regex: [expect.any(String)] });
    expect(config.outbounds).toHaveLength(2);
  });

  it('builds a Reality + Vision outbound and a TUN inbound', () => {
    const config = buildSingBoxConfig(reality, { bypassApps: [], blockedApps: [] }) as Record<string, unknown>;
    const outbound = (config.outbounds as Rule[])[0];
    expect(outbound).toMatchObject({
      type: 'vless',
      tag: 'proxy',
      server: 'vpn.example.com',
      server_port: 443,
      uuid: UUID,
      flow: 'xtls-rprx-vision',
      tls: {
        enabled: true,
        server_name: 'www.microsoft.com',
        utls: { enabled: true, fingerprint: 'chrome' },
        reality: { enabled: true, public_key: PBK, short_id: '6ba85179' },
      },
    });
    const tun = (config.inbounds as Rule[])[0];
    expect(tun).toMatchObject({ type: 'tun', interface_name: TUN_INTERFACE_NAME, auto_route: true });
    expect(config.route).toMatchObject({ final: 'proxy', auto_detect_interface: true, find_process: false });
  });

  it('puts blocked programs first, then standard and nonstandard DNS, then bypass, then private networks', () => {
    const config = buildSingBoxConfig(reality, {
      bypassApps: ['C:\\Games\\Game.exe'],
      blockedApps: ['C:\\Tools\\Spy.exe'],
    });
    const rules = route(config);
    expect(rules[0]).toEqual({
      process_path_regex: ['(?i)^C:\\\\Tools\\\\Spy\\.exe$'],
      action: 'reject',
    });
    expect(rules[1]).toEqual({ port: 53, action: 'hijack-dns' });
    expect(rules[2]).toEqual({ action: 'sniff', sniffer: ['dns'] });
    expect(rules[3]).toEqual({ protocol: 'dns', action: 'hijack-dns' });
    expect(rules[4]).toEqual({
      process_path_regex: ['(?i)^C:\\\\Games\\\\Game\\.exe$'],
      action: 'route',
      outbound: 'direct',
    });
    expect(rules[5]).toEqual({ ip_is_private: true, action: 'route', outbound: 'direct' });
    expect((config.route as Record<string, unknown>).find_process).toBe(true);
  });

  it('sends the DNS of bypassed programs to the system resolver and rejects the DNS of blocked ones', () => {
    const config = buildSingBoxConfig(reality, {
      bypassApps: ['C:\\Games\\Game.exe'],
      blockedApps: ['C:\\Tools\\Spy.exe'],
    });
    const dns = config.dns as { rules: Rule[]; final: string };
    expect(dns.rules[0]).toMatchObject({
      action: 'reject',
      process_path_regex: ['(?i)^C:\\\\Tools\\\\Spy\\.exe$'],
    });
    expect(dns.rules).toContainEqual({ domain: ['vpn.example.com'], action: 'route', server: 'dns-direct' });
    expect(dns.rules).toContainEqual({
      process_path_regex: ['(?i)^C:\\\\Games\\\\Game\\.exe$'],
      action: 'route',
      server: 'dns-direct',
    });
    expect(dns.final).toBe('dns-remote');
  });

  it('matches blocked programs whatever the casing of their folders', () => {
    const config = buildSingBoxConfig(reality, {
      bypassApps: [],
      blockedApps: ['C:\\Program Files\\Spy (x64)\\Spy.exe'],
    });
    const [blocked] = route(config)[0].process_path_regex as string[];
    expect(blocked.startsWith('(?i)^')).toBe(true);
    const matcher = new RegExp(blocked.slice(4), 'i');
    expect(matcher.test('c:\\PROGRAM FILES\\spy (X64)\\SPY.EXE')).toBe(true);
    expect(matcher.test('C:\\Program Files\\Spy (x64)\\Spy.exe.bak')).toBe(false);
  });

  it('adds no process rules when both lists are empty', () => {
    const rules = route(buildSingBoxConfig(reality, { bypassApps: [], blockedApps: [] }));
    expect(rules.some((rule) => 'process_path_regex' in rule)).toBe(false);
  });

  it('keeps hostile-looking path text as inert JSON data', () => {
    const evil = 'C:\\x\\a","action":"route","outbound":"direct.exe';
    const text = serializeSingBoxConfig(buildSingBoxConfig(reality, { bypassApps: [], blockedApps: [evil] }));
    const parsed = JSON.parse(text) as { route: { rules: Rule[] } };
    expect(parsed.route.rules[0].action).toBe('reject');
    const [pattern] = parsed.route.rules[0].process_path_regex as string[];
    const matcher = new RegExp(pattern.slice(4), 'i');
    expect(matcher.test(evil)).toBe(true);
    expect(matcher.test(evil + '.exe')).toBe(false);
  });

  it('maps TLS + websocket and grpc transports', () => {
    const ws = buildSingBoxConfig(link('security=tls&type=ws&path=%2Fray&host=cdn.example.com&alpn=h2'), {
      bypassApps: [],
      blockedApps: [],
    });
    const wsOut = (ws.outbounds as Rule[])[0];
    expect(wsOut.transport).toEqual({ type: 'ws', path: '/ray', headers: { Host: 'cdn.example.com' } });
    expect(wsOut.tls).toMatchObject({ enabled: true, server_name: 'vpn.example.com', alpn: ['h2'] });
    expect((wsOut.tls as Rule).reality).toBeUndefined();
    const grpc = buildSingBoxConfig(link('security=tls&type=grpc&serviceName=svc'), {
      bypassApps: [],
      blockedApps: [],
    });
    expect((grpc.outbounds as Rule[])[0].transport).toEqual({ type: 'grpc', service_name: 'svc' });
  });

  it('omits tls for security=none', () => {
    const plain = buildSingBoxConfig(link('security=none'), { bypassApps: [], blockedApps: [] });
    expect((plain.outbounds as Rule[])[0].tls).toBeUndefined();
  });

  describe('mode "selected"', () => {
    const selectedRules = {
      bypassApps: ['C:\\Games\\Game.exe'],
      blockedApps: ['C:\\Tools\\Spy.exe'],
      routingMode: 'selected' as const,
      selectedApps: ['C:\\Apps\\Chat.exe'],
    };
    const config = buildSingBoxConfig(reality, selectedRules);

    it('sends only the selected programs to the proxy and everything else direct', () => {
      expect(route(config)).toEqual([
        { process_path_regex: ['(?i)^C:\\\\Tools\\\\Spy\\.exe$'], action: 'reject' },
        { port: 53, action: 'hijack-dns' },
        { action: 'sniff', sniffer: ['dns'] },
        { protocol: 'dns', action: 'hijack-dns' },
        { ip_is_private: true, action: 'route', outbound: 'direct' },
        { process_path_regex: [expect.stringContaining('(?i)^')], action: 'route', outbound: 'proxy' },
      ]);
      expect(config.route).toMatchObject({ final: 'direct', find_process: true, auto_detect_interface: true });
    });

    it('ignores the bypass list: everything unlisted is already direct', () => {
      expect(JSON.stringify(config)).not.toContain('Game.exe');
    });

    it('sends all DNS through the tunnel (Windows resolves in svchost.exe, not in the program) and only the server name directly', () => {
      const dns = config.dns as { rules: Rule[]; final: string; servers: Rule[] };
      expect(dns.final).toBe('dns-remote');
      expect(dns.servers.find((server) => server.tag === 'dns-remote')).toMatchObject({ detour: 'proxy' });
      expect(dns.rules).toContainEqual({ domain: ['vpn.example.com'], action: 'route', server: 'dns-direct' });
      expect(dns.rules.filter((rule) => rule.server === 'dns-direct')).toHaveLength(1);
      // The DNS queries themselves are captured whatever program sent them.
      expect(route(config)).toContainEqual({ protocol: 'dns', action: 'hijack-dns' });
    });

    it('closes the Windows multi-homed DNS leak with strict_route', () => {
      expect((config.inbounds as Rule[])[0]).toMatchObject({ type: 'tun', auto_route: true, strict_route: true });
      const all = buildSingBoxConfig(reality, { bypassApps: [], blockedApps: [] });
      expect((all.inbounds as Rule[])[0]).toMatchObject({ strict_route: false });
    });

    it('is the same as before for the default mode', () => {
      const all = buildSingBoxConfig(reality, {
        bypassApps: [],
        blockedApps: [],
        selectedApps: ['C:\\Apps\\Chat.exe'],
      });
      expect(JSON.stringify(all)).not.toContain('Chat.exe');
      expect(all.route).toMatchObject({ final: 'proxy' });
    });

    it('keeps hostile selected paths inert', () => {
      const evil = 'C:\\x\\a","action":"route","outbound":"direct.exe';
      const parsed = JSON.parse(
        serializeSingBoxConfig(buildSingBoxConfig(reality, { ...selectedRules, selectedApps: [evil] })),
      ) as { route: { rules: Rule[] } };
      const rule = parsed.route.rules.at(-1)!;
      expect(rule.outbound).toBe('proxy');
      const [pattern] = rule.process_path_regex as string[];
      const matcher = new RegExp(pattern.slice(4), 'i');
      expect(matcher.test(evil)).toBe(true);
      expect(matcher.test(evil.toUpperCase())).toBe(true);
      expect(matcher.test(evil + '.exe')).toBe(false);
      expect(matcher.test(evil.replace('.exe', 'Xexe'))).toBe(false);
    });
  });

  describe('probe inbound', () => {
    const probe = { port: 41234, username: 'u', password: 'p' };

    it('adds a local password-protected proxy that always goes to the VLESS server', () => {
      for (const routingMode of ['all', 'selected'] as const) {
        const config = buildSingBoxConfig(
          reality,
          { bypassApps: [], blockedApps: [], routingMode, selectedApps: [] },
          probe,
        );
        expect((config.inbounds as Rule[])[1]).toEqual({
          type: 'mixed',
          tag: 'probe-in',
          listen: '127.0.0.1',
          listen_port: 41234,
          users: [{ username: 'u', password: 'p' }],
        });
        expect(route(config)[0]).toEqual({ inbound: ['probe-in'], action: 'route', outbound: 'proxy' });
      }
    });

    it('comes after the reject rule, so a blocked program cannot use it', () => {
      const config = buildSingBoxConfig(reality, { bypassApps: [], blockedApps: ['C:\\Tools\\Spy.exe'] }, probe);
      expect(route(config)[0].action).toBe('reject');
      expect(route(config)[1]).toMatchObject({ inbound: ['probe-in'] });
    });

    it('is absent without a probe', () => {
      expect((buildSingBoxConfig(reality, { bypassApps: [], blockedApps: [] }).inbounds as Rule[]).length).toBe(1);
    });
  });
});
