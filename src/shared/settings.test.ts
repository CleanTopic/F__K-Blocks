import { describe, expect, it } from 'vitest';
import { allCandidateList, composeStrategy } from '../engine/blockcheck';
import { defaultVpnSettings, MAX_VPN_APPS } from './vpn';
import { MAX_CUSTOM_SERVICES, MAX_DOMAINS_PER_SERVICE, MAX_EXCLUSIONS } from './config';
import {
  defaultPreferences,
  defaultSettings,
  defaultUpdatePreferences,
  parsePreferences,
  serializePreferences,
  validateSettings,
} from './settings';

let counter = 0;
const ids = () => `svc-test${++counter}`;
const steam = { name: 'Steam', domains: ['steampowered.com', 'steamcommunity.com'], url: null, enabled: true };

describe('validateSettings', () => {
  it('keeps normalized zapret apps separate from VPN and rejects ambiguous or invalid selections', () => {
    const { settings, issues } = validateSettings({ zapretApps: ['c:/Apps/Game.exe'] });
    expect(issues).toEqual([]);
    expect(settings.zapretApps).toEqual(['C:\\Apps\\Game.exe']);
    expect(validateSettings({ ...settings, zapretApps: [] }).settings.zapretApps).toBeUndefined();
    for (const zapretApps of [
      ['program.exe'],
      ['C:/Apps/Demo.exe', 'c:/apps/demo.exe'],
      ['//server/share/test.exe'],
      'x',
    ]) {
      expect(validateSettings({ zapretApps }).issues[0]?.path).toBe('zapretApps');
    }
  });
  it('ignores a leftover update check switch: update checks cannot be turned off', () => {
    for (const checkUpdates of [false, 'no', true]) {
      const result = validateSettings({ checkUpdates }, ids);
      expect(result.settings).toEqual(defaultSettings());
      expect(result.issues).toEqual([]);
      expect(result.settings).not.toHaveProperty('checkUpdates');
    }
  });

  it('accepts the defaults', () => {
    expect(validateSettings(defaultSettings(), ids)).toEqual({ settings: defaultSettings(), issues: [] });
  });

  it('normalises services, generates ids and deduplicates domains', () => {
    const { settings, issues } = validateSettings(
      {
        ...defaultSettings(),
        services: [
          { ...steam, name: '  Steam   Store ', domains: ['SteamPowered.com', 'steampowered.com', 'пример.рф'] },
        ],
      },
      () => 'svc-fixed',
    );
    expect(issues).toEqual([]);
    expect(settings.services).toEqual([
      {
        id: 'svc-fixed',
        name: 'Steam Store',
        domains: ['steampowered.com', 'xn--e1afmkfd.xn--p1ai'],
        url: null,
        enabled: true,
      },
    ]);
  });

  it('keeps a valid id and replaces invalid or duplicate ones', () => {
    const input = {
      services: [
        { ...steam, id: 'my-steam' },
        { ...steam, name: 'Other', id: 'my-steam' },
        { ...steam, name: 'Third', id: '../etc/passwd' },
      ],
    };
    const { settings } = validateSettings(input, ids);
    const keys = settings.services.map((service) => service.id);
    expect(keys[0]).toBe('my-steam');
    expect(new Set(keys).size).toBe(3);
    expect(keys.every((key) => /^[a-z0-9][a-z0-9-]*$/.test(key))).toBe(true);
  });

  it('never accepts an id that collides with a built-in', () => {
    const { settings } = validateSettings({ services: [{ ...steam, id: 'discord' }] }, ids);
    expect(settings.services[0].id).not.toBe('discord');
  });

  it('reports invalid domains with their path and drops them', () => {
    const { settings, issues } = validateSettings(
      { services: [{ ...steam, domains: ['good.com', 'https://bad.com/x', 'ex ample.com'] }] },
      ids,
    );
    expect(settings.services[0].domains).toEqual(['good.com']);
    expect(issues.map((issue) => issue.path)).toEqual(['services.0.domains.1', 'services.0.domains.2']);
  });

  it('rejects a service without any valid domain', () => {
    const { settings, issues } = validateSettings({ services: [{ ...steam, domains: ['bad..com'] }] }, ids);
    expect(settings.services).toEqual([]);
    expect(issues.length).toBeGreaterThan(0);
  });

  it.each([
    ['empty name', ''],
    ['whitespace name', '   '],
    ['control characters', 'Ste\u0000am'],
    ['bidi override', 'Ste‮am'],
    ['too long', 'x'.repeat(41)],
    ['non-string', 5],
    ['duplicate of a built-in', 'discord'],
  ])('rejects the name: %s', (_label, name) => {
    const { settings, issues } = validateSettings({ services: [{ ...steam, name }] }, ids);
    expect(settings.services).toEqual([]);
    expect(issues[0].path).toBe('services.0.name');
  });

  it('turns line breaks inside a name into plain spaces', () => {
    const { settings } = validateSettings({ services: [{ ...steam, name: 'Ste\u2028a\nm' }] }, ids);
    expect(settings.services[0].name).toBe('Ste a m');
  });

  it('rejects duplicate service names case-insensitively', () => {
    const { settings, issues } = validateSettings({ services: [steam, { ...steam, name: 'STEAM' }] }, ids);
    expect(settings.services).toHaveLength(1);
    expect(issues).toHaveLength(1);
  });

  it('validates the probe URL against the service domains', () => {
    expect(
      validateSettings({ services: [{ ...steam, url: 'https://steampowered.com/' }] }, ids).settings.services[0].url,
    ).toBe('https://steampowered.com/');
    const bad = validateSettings({ services: [{ ...steam, url: 'https://evil.com/' }] }, ids);
    expect(bad.issues.map((issue) => issue.path)).toEqual(['services.0.url']);
    expect(bad.settings.services[0].url).toBeNull();
    expect(validateSettings({ services: [{ ...steam, url: '' }] }, ids).issues).toEqual([]);
  });

  it('enforces the limits on services, domains and exclusions', () => {
    const many = Array.from({ length: MAX_CUSTOM_SERVICES + 1 }, (_, index) => ({ ...steam, name: `S${index}` }));
    const services = validateSettings({ services: many }, ids);
    expect(services.settings.services).toHaveLength(MAX_CUSTOM_SERVICES);
    expect(services.issues.some((issue) => issue.path === 'services')).toBe(true);

    const domains = Array.from({ length: MAX_DOMAINS_PER_SERVICE + 1 }, (_, index) => `d${index}.com`);
    const tooManyDomains = validateSettings({ services: [{ ...steam, domains }] }, ids);
    expect(tooManyDomains.settings.services[0].domains).toHaveLength(MAX_DOMAINS_PER_SERVICE);
    expect(tooManyDomains.issues).toHaveLength(1);

    const exclusions = Array.from({ length: MAX_EXCLUSIONS + 1 }, (_, index) => `e${index}.com`);
    const tooManyExclusions = validateSettings({ exclusions }, ids);
    expect(tooManyExclusions.settings.exclusions).toHaveLength(MAX_EXCLUSIONS);
    expect(tooManyExclusions.issues).toHaveLength(1);
  });

  it('normalises exclusions and drops duplicates', () => {
    const { settings, issues } = validateSettings({ exclusions: ['Gosuslugi.RU', 'gosuslugi.ru', 'сбер.рф'] }, ids);
    expect(issues).toEqual([]);
    expect(settings.exclusions).toEqual(['gosuslugi.ru', 'xn--90ai7ab.xn--p1ai']);
  });

  it('rejects malicious exclusions', () => {
    const { settings, issues } = validateSettings(
      { exclusions: ['bank.com\n--hostlist=/etc/passwd', '--debug', '*.bank.com', 'https://bank.com', 42, null] },
      ids,
    );
    expect(settings.exclusions).toEqual([]);
    expect(issues).toHaveLength(6);
  });

  it('refuses an exclusion that covers a service domain', () => {
    const { settings, issues } = validateSettings(
      { services: [steam], exclusions: ['steampowered.com', 'com.example.org'] },
      ids,
    );
    expect(settings.exclusions).toEqual(['com.example.org']);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('Steam');
  });

  it('allows excluding a subdomain of a service domain', () => {
    const { settings, issues } = validateSettings({ services: [steam], exclusions: ['pay.steampowered.com'] }, ids);
    expect(issues).toEqual([]);
    expect(settings.exclusions).toEqual(['pay.steampowered.com']);
  });

  it('refuses an exclusion that breaks the check of an enabled built-in, but not of a disabled one', () => {
    const blocked = validateSettings({ exclusions: ['discord.com'] }, ids);
    expect(blocked.settings.exclusions).toEqual([]);
    expect(blocked.issues[0].message).toContain('Discord');
    const allowed = validateSettings({ builtin: { discord: false, youtube: true }, exclusions: ['discord.com'] }, ids);
    expect(allowed.issues).toEqual([]);
    expect(allowed.settings.exclusions).toEqual(['discord.com']);
  });

  it('reads built-in switches strictly', () => {
    expect(validateSettings({ builtin: { discord: false } }, ids).settings.builtin).toEqual({
      discord: false,
      youtube: true,
    });
    const { issues } = validateSettings({ builtin: { discord: 'no', youtube: 0, other: true } }, ids);
    expect(issues.map((issue) => issue.path)).toEqual(['builtin.discord', 'builtin.youtube']);
  });

  it.each([null, undefined, 'text', 12, [], true])('falls back to defaults for %j', (input) => {
    const { settings, issues } = validateSettings(input, ids);
    expect(settings).toEqual(defaultSettings());
    expect(issues).toHaveLength(1);
  });

  it('ignores prototype pollution keys', () => {
    const input = JSON.parse('{"__proto__": {"polluted": true}, "services": [], "constructor": {"x": 1}}');
    const { settings } = validateSettings(input, ids);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(settings).sort()).toEqual(['autoSearch', 'builtin', 'exclusions', 'services']);
  });

  it('does not modify its input', () => {
    const input = { services: [{ ...steam, domains: ['A.com'] }], exclusions: ['B.com'] };
    const copy = structuredClone(input);
    validateSettings(input, ids);
    expect(input).toEqual(copy);
  });
});

describe('parsePreferences: generatedStrategy (v4)', () => {
  const candidate = allCandidateList()[10];
  const file = (generatedStrategy: unknown) => ({
    version: 4,
    enabled: true,
    lastStrategy: candidate.id,
    generatedStrategy,
  });
  const valid = { args: candidate.args, createdAt: '2026-12-01T10:00:00.000Z', zapretVersion: 'v1.0.4' };

  it('keeps a valid strategy and takes the id and the name from the generator, not from the file', () => {
    const parsed = parsePreferences(file({ ...valid, id: 'auto-00000000', name: 'Evil <b>name</b>' }), ids);
    expect(parsed.generatedStrategy).toEqual({
      id: candidate.id,
      name: candidate.name,
      args: candidate.args,
      createdAt: '2026-12-01T10:00:00.000Z',
      zapretVersion: 'v1.0.4',
    });
  });

  it('keeps a valid lastSuccessAt and drops a broken one without refusing the strategy', () => {
    expect(
      parsePreferences(file({ ...valid, lastSuccessAt: '2026-12-05T08:00:00Z' }), ids).generatedStrategy?.lastSuccessAt,
    ).toBe('2026-12-05T08:00:00.000Z');
    const broken = parsePreferences(file({ ...valid, lastSuccessAt: 'yesterday' }), ids).generatedStrategy;
    expect(broken).not.toBeNull();
    expect(broken).not.toHaveProperty('lastSuccessAt');
  });

  it('migrates v1-v3 files that have no generatedStrategy', () => {
    for (const version of [undefined, 2, 3]) {
      const parsed = parsePreferences({ version, enabled: true, lastStrategy: 'tls-split' }, ids);
      expect(parsed.generatedStrategy).toBeNull();
      expect(parsed.lastStrategy).toBe('tls-split');
    }
  });

  it('roundtrips a found strategy through serialize and parse', () => {
    const preferences = {
      ...parsePreferences({}, ids),
      lastStrategy: candidate.id,
      generatedStrategy: parsePreferences(file(valid), ids).generatedStrategy,
    };
    expect(preferences.generatedStrategy).not.toBeNull();
    expect(parsePreferences(JSON.parse(serializePreferences(preferences)), ids)).toEqual(preferences);
  });

  it.each([
    ['arguments that are not a generated candidate', { ...valid, args: ['--lua-desync=multisplit:pos=7'] }],
    ['an injected flag', { ...valid, args: [...candidate.args, '--debug'] }],
    ['a command in a value', { ...valid, args: ['--lua-desync=fake --lua-init=@evil.lua'] }],
    ['a broken date', { ...valid, createdAt: 'yesterday' }],
    ['a missing date', { args: valid.args, zapretVersion: 'v1.0.4' }],
    ['a weird version', { ...valid, zapretVersion: '1.0.4; rm -rf' }],
    ['not an object', 'auto-12345678'],
    ['null', null],
  ])('drops %s', (_name, value) => {
    const parsed = parsePreferences(file(value), ids);
    expect(parsed.generatedStrategy).toBeNull();
    // The rest of the file survives.
    expect(parsed.enabled).toBe(true);
  });
});

describe('parsePreferences (migration)', () => {
  it('migrates the old two-field format by adding default settings', () => {
    expect(parsePreferences({ enabled: false, lastStrategy: 'tls-split' }, ids)).toEqual({
      enabled: false,
      lastStrategy: 'tls-split',
      generatedStrategy: null,
      settings: defaultSettings(),
      updates: defaultUpdatePreferences(),
      vpn: defaultVpnSettings(),
    });
  });

  it.each([null, undefined, 'x', 5, [], {}, { enabled: 'yes', lastStrategy: 7 }])('returns defaults for %j', (raw) => {
    expect(parsePreferences(raw, ids)).toEqual({
      enabled: true,
      lastStrategy: null,
      generatedStrategy: null,
      settings: defaultSettings(),
      updates: defaultUpdatePreferences(),
      vpn: defaultVpnSettings(),
    });
  });

  it('drops a strategy id that is not a plain identifier', () => {
    expect(parsePreferences({ lastStrategy: '--evil flag' }, ids).lastStrategy).toBeNull();
  });

  it('roundtrips the current format', () => {
    const preferences = {
      enabled: true,
      lastStrategy: 'balanced-fake',
      generatedStrategy: null,
      settings: {
        builtin: { discord: true, youtube: false },
        services: [
          {
            id: 'svc-1',
            name: 'Steam',
            domains: ['steampowered.com'],
            url: 'https://steampowered.com/',
            enabled: false,
          },
        ],
        exclusions: ['gosuslugi.ru'],
        autoSearch: 'full' as const,
      },
      updates: {
        lastCheckedAt: 1_700_000_000_000,
        dismissedVersion: '1.2.0',
        latest: {
          version: '1.3.0',
          url: 'https://github.com/CleanTopic/F__K-Blocks/releases/tag/v1.3.0',
          notes: 'Fixes',
        },
      },
      vpn: {
        experimental: true,
        activeProfileId: 'vpn-abc123def456',
        routingMode: 'selected' as const,
        selectedApps: ['C:\\Apps\\chat.exe'],
        killSwitch: false,
        strictDns: true,
        bypassApps: ['C:\\Games\\game.exe'],
        blockedApps: ['C:\\Tools\\tracker.exe'],
        blockWithFirewall: true,
      },
    };
    const text = serializePreferences(preferences);
    expect(JSON.parse(text).version).toBe(5);
    expect(parsePreferences(JSON.parse(text), ids)).toEqual(preferences);
  });

  it('sanitises a hand-edited file field by field without losing the rest', () => {
    const parsed = parsePreferences(
      {
        version: 2,
        enabled: false,
        lastStrategy: 'tls-split',
        settings: {
          builtin: { discord: false },
          services: [{ name: 'Bad', domains: ['x y.com'] }, steam],
          exclusions: ['ok.com', '../bad'],
        },
      },
      ids,
    );
    expect(parsed.enabled).toBe(false);
    expect(parsed.lastStrategy).toBe('tls-split');
    expect(parsed.settings.builtin.discord).toBe(false);
    expect(parsed.settings.services.map((service) => service.name)).toEqual(['Steam']);
    expect(parsed.settings.exclusions).toEqual(['ok.com']);
  });

  it('migrates a v2 file: checking is on, nothing was checked yet', () => {
    const parsed = parsePreferences(
      {
        version: 2,
        enabled: true,
        lastStrategy: null,
        settings: { builtin: { discord: true, youtube: true }, services: [], exclusions: ['a.com'] },
      },
      ids,
    );
    expect(parsed.settings.exclusions).toEqual(['a.com']);
    expect(parsed.updates).toEqual(defaultUpdatePreferences());
  });

  it('migrates a file with update checks turned off: the old switch is dropped', () => {
    const parsed = parsePreferences(
      { version: 4, enabled: true, settings: { builtin: {}, services: [], exclusions: [], checkUpdates: false } },
      ids,
    );
    expect(parsed.settings).not.toHaveProperty('checkUpdates');
    expect(JSON.parse(serializePreferences(parsed)).settings).not.toHaveProperty('checkUpdates');
  });

  it('sanitises stored update bookkeeping', () => {
    const parsed = parsePreferences(
      {
        updates: {
          lastCheckedAt: -5,
          dismissedVersion: 'v2.0.0-beta',
          latest: { version: '1.0.0', url: 'https://evil.example/releases/' },
        },
      },
      ids,
    );
    expect(parsed.updates).toEqual(defaultUpdatePreferences());
    expect(parsePreferences({ updates: { dismissedVersion: 'v1.4.2' } }, ids).updates.dismissedVersion).toBe('1.4.2');
  });

  it('accepts files written by a newer version without throwing', () => {
    expect(() => parsePreferences({ version: 99, enabled: true, settings: { futureField: 1 } }, ids)).not.toThrow();
  });
});

describe('generatedStrategy with HTTP and QUIC chains (additive format change)', () => {
  const tls = allCandidateList('tls')[10];
  const http = allCandidateList('http')[3];
  const quic = allCandidateList('quic')[1];
  const base = { createdAt: '2026-12-01T10:00:00.000Z', zapretVersion: 'v1.0.4' };
  const parse = (generatedStrategy: unknown) =>
    parsePreferences({ version: 4, generatedStrategy }, ids).generatedStrategy;

  it('reads a strategy of the first version (TLS chain only) unchanged', () => {
    const parsed = parse({ ...base, id: tls.id, name: tls.name, args: tls.args });
    expect(parsed).toEqual({ id: tls.id, name: tls.name, args: tls.args, ...base });
    expect(parsed).not.toHaveProperty('httpArgs');
    expect(parsed).not.toHaveProperty('quicArgs');
  });

  it('keeps the HTTP and QUIC chains and derives the id and the name from the generator', () => {
    const parsed = parse({
      ...base,
      id: 'auto-00000000',
      name: 'Evil',
      args: tls.args,
      httpArgs: http.args,
      quicArgs: quic.args,
    })!;
    expect(parsed.args).toEqual(tls.args);
    expect(parsed.httpArgs).toEqual(http.args);
    expect(parsed.quicArgs).toEqual(quic.args);
    expect(parsed.id).toBe(composeStrategy({ tls, http, quic }).id);
    expect(parsed.name).toBe(`${tls.name} + ${http.name} + ${quic.name}`);
  });

  it('treats null chains as absent', () => {
    expect(parse({ ...base, args: tls.args, httpArgs: null, quicArgs: null })?.id).toBe(tls.id);
  });

  it.each([
    ['an HTTP chain from the TLS list', { httpArgs: tls.args }],
    ['an unknown HTTP chain', { httpArgs: ['--lua-desync=exec:cmd=calc'] }],
    ['an HTTP chain in the QUIC slot', { quicArgs: http.args }],
    ['an empty HTTP chain', { httpArgs: [] }],
    ['a non-array HTTP chain', { httpArgs: '--lua-desync=http_hostcase' }],
  ])('drops the whole strategy for %s', (_name, extra) => {
    expect(parse({ ...base, args: tls.args, ...extra })).toBeNull();
  });

  it('round-trips through serialisation', () => {
    const preferences = parsePreferences({ generatedStrategy: { ...base, args: tls.args, httpArgs: http.args } }, ids);
    expect(parsePreferences(JSON.parse(serializePreferences(preferences)), ids)).toEqual(preferences);
  });
});

describe('settings: autoSearch', () => {
  it('defaults to the quick mode, also for files written before the setting existed', () => {
    expect(defaultSettings().autoSearch).toBe('fast');
    expect(
      validateSettings({ builtin: { discord: true, youtube: true }, services: [], exclusions: [] }, ids).settings
        .autoSearch,
    ).toBe('fast');
    expect(parsePreferences({ version: 4, enabled: true, lastStrategy: null }, ids).settings.autoSearch).toBe('fast');
  });

  it('accepts fast and full and reports anything else without storing it', () => {
    expect(validateSettings({ autoSearch: 'full' }, ids).settings.autoSearch).toBe('full');
    expect(validateSettings({ autoSearch: 'fast' }, ids).settings.autoSearch).toBe('fast');
    const bad = validateSettings({ autoSearch: 'everything' }, ids);
    expect(bad.settings.autoSearch).toBe('fast');
    expect(bad.issues.map((issue) => issue.path)).toContain('autoSearch');
  });
});

describe('VPN preferences (v5)', () => {
  it('migrates v1-v4 files to the defaults: experimental mode off, no programs', () => {
    for (const version of [undefined, 1, 2, 3, 4]) {
      const parsed = parsePreferences(
        { version, enabled: true, lastStrategy: 'tls-split', settings: defaultSettings() },
        ids,
      );
      expect(parsed.vpn).toEqual({
        experimental: false,
        activeProfileId: null,
        routingMode: 'all',
        selectedApps: [],
        killSwitch: true,
        strictDns: true,
        bypassApps: [],
        blockedApps: [],
        blockWithFirewall: false,
      });
      expect(parsed.lastStrategy).toBe('tls-split');
    }
  });

  it('keeps valid VPN fields and drops hostile program paths', () => {
    const parsed = parsePreferences(
      {
        version: 5,
        vpn: {
          experimental: true,
          activeProfileId: 'vpn-abc123def456',
          bypassApps: [
            'c:/Games/Game.exe',
            'C:\\Games\\game.EXE',
            'calc.exe',
            '\\\\host\\share\\x.exe',
            'C:\\a\\..\\b.exe',
            'C:\\x\\y.exe" /x',
            42,
          ],
          blockedApps: ['D:\\Apps\\Spy.exe'],
          blockWithFirewall: 'yes',
        },
      },
      ids,
    );
    expect(parsed.vpn.experimental).toBe(true);
    expect(parsed.vpn.activeProfileId).toBe('vpn-abc123def456');
    expect(parsed.vpn.bypassApps).toEqual(['C:\\Games\\Game.exe']);
    expect(parsed.vpn.blockedApps).toEqual(['D:\\Apps\\Spy.exe']);
    expect(parsed.vpn.blockWithFirewall).toBe(false);
  });

  it('keeps a program that is in both lists only in the block list', () => {
    const parsed = parsePreferences(
      { vpn: { bypassApps: ['C:\\a.exe', 'C:\\b.exe'], blockedApps: ['c:\\A.EXE'] } },
      ids,
    );
    expect(parsed.vpn.blockedApps).toEqual(['C:\\A.EXE']);
    expect(parsed.vpn.bypassApps).toEqual(['C:\\b.exe']);
  });

  it('ignores a malformed profile id and non-object VPN data', () => {
    expect(parsePreferences({ vpn: { activeProfileId: '../../x' } }, ids).vpn.activeProfileId).toBeNull();
    expect(parsePreferences({ vpn: 'on' }, ids).vpn).toEqual(defaultPreferences().vpn);
  });

  it('caps the list size', () => {
    const many = Array.from({ length: 500 }, (_, index) => `C:\\apps\\app${index}.exe`);
    expect(parsePreferences({ vpn: { bypassApps: many } }, ids).vpn.bypassApps).toHaveLength(MAX_VPN_APPS);
  });
});
