import { describe, expect, it } from 'vitest';
import { allServicesAvailable, serviceVerdict } from './availability';
import { MAX_PROBED_DOMAINS_PER_SERVICE } from './config';
import type { ProbeResult } from './contracts';
import { buildServicePlan } from './service-plan';
import { defaultSettings, validateSettings } from './settings';

const settingsWith = (patch: unknown) =>
  validateSettings({ ...defaultSettings(), ...(patch as object) }, () => 'svc-x').settings;
const result = (serviceId: string, ok: boolean, extra: Partial<ProbeResult> = {}): ProbeResult => ({
  serviceId,
  service: serviceId,
  decisive: true,
  target: `${serviceId}.example`,
  protocol: 'HTTP/1.1',
  ok,
  latencyMs: ok ? 1 : null,
  detail: '',
  ...extra,
});

describe('buildServicePlan', () => {
  it('checks both built-ins by default and bypasses their domains', () => {
    const plan = buildServicePlan(defaultSettings());
    expect(plan.checked.map((service) => service.id)).toEqual(['discord', 'youtube']);
    expect(plan.tlsDomains).toEqual(
      expect.arrayContaining(['discord.com', 'youtube.com', 'googlevideo.com', 'ytimg.com', 'youtubei.googleapis.com']),
    );
    expect(plan.quicDomains).toContain('youtube.com');
    expect(plan.quicDomains).not.toContain('discord.com');
    expect(plan.excludeDomains).toEqual([]);
    expect(plan.targets.some((target) => target.serviceId === 'control')).toBe(true);
  });

  it('adds custom domains to the hostlists and to the probe targets', () => {
    const plan = buildServicePlan(
      settingsWith({
        services: [
          {
            name: 'Steam',
            domains: ['steampowered.com', 'steamcommunity.com'],
            url: 'https://steamcommunity.com/market',
            enabled: true,
          },
        ],
      }),
    );
    expect(plan.checked.map((service) => service.id)).toEqual(['discord', 'youtube', 'svc-x']);
    expect(plan.tlsDomains).toEqual(expect.arrayContaining(['steampowered.com', 'steamcommunity.com']));
    expect(plan.quicDomains).toEqual(expect.arrayContaining(['steampowered.com', 'steamcommunity.com']));
    const custom = plan.targets.filter((target) => target.serviceId === 'svc-x');
    // The URL host is probed first, with the URL's path; the other domain follows.
    expect(custom.map((target) => [target.hostname, target.path, target.scheme])).toEqual([
      ['steamcommunity.com', '/market', 'https'],
      ['steampowered.com', '/', 'https'],
    ]);
    expect(custom.every((target) => target.decisive && target.reachOnly)).toBe(true);
  });

  it('probes at most a few domains per service but bypasses all of them', () => {
    const domains = Array.from({ length: 10 }, (_, index) => `d${index}.example.com`);
    const plan = buildServicePlan(settingsWith({ services: [{ name: 'Many', domains, url: null, enabled: true }] }));
    expect(plan.targets.filter((target) => target.serviceId === 'svc-x')).toHaveLength(MAX_PROBED_DOMAINS_PER_SERVICE);
    expect(plan.tlsDomains).toEqual(expect.arrayContaining(domains));
  });

  it('removes a disabled built-in from the check and probes, but keeps its bypass', () => {
    const plan = buildServicePlan(settingsWith({ builtin: { discord: false, youtube: true } }));
    expect(plan.checked.map((service) => service.id)).toEqual(['youtube']);
    expect(plan.targets.some((target) => target.serviceId === 'discord')).toBe(false);
    expect(plan.tlsDomains).toContain('discord.com');
  });

  it('keeps a disabled custom service bypassed but neither checked nor probed', () => {
    const plan = buildServicePlan(
      settingsWith({ services: [{ name: 'Off', domains: ['off.example.com'], url: null, enabled: false }] }),
    );
    expect(plan.checked.map((service) => service.id)).not.toContain('svc-x');
    expect(plan.targets.some((target) => target.serviceId === 'svc-x')).toBe(false);
    expect(plan.tlsDomains).toContain('off.example.com');
  });

  it('has nothing to check when every service is disabled', () => {
    const plan = buildServicePlan(settingsWith({ builtin: { discord: false, youtube: false } }));
    expect(plan.checked).toEqual([]);
    expect(plan.targets.every((target) => target.serviceId === 'control')).toBe(true);
  });

  it('passes exclusions through for --hostlist-exclude', () => {
    expect(buildServicePlan(settingsWith({ exclusions: ['gosuslugi.ru', 'sberbank.ru'] })).excludeDomains).toEqual([
      'gosuslugi.ru',
      'sberbank.ru',
    ]);
  });

  it('deduplicates domains shared with built-ins', () => {
    const plan = buildServicePlan(
      settingsWith({
        services: [{ name: 'YT mirror', domains: ['youtube.com', 'new.example.com'], url: null, enabled: true }],
      }),
    );
    expect(plan.tlsDomains.filter((domain) => domain === 'youtube.com')).toHaveLength(1);
  });
});

describe('service availability ("all enabled services are available")', () => {
  it('is available only when every decisive HTTP/1.1 result of the service is ok', () => {
    expect(serviceVerdict([], 'discord')).toBe('waiting');
    expect(serviceVerdict([result('discord', true)], 'discord')).toBe('available');
    expect(serviceVerdict([result('discord', true), result('discord', false)], 'discord')).toBe('unavailable');
  });

  it('ignores supplementary and non-HTTP results', () => {
    const results = [
      result('discord', true),
      result('discord', false, { decisive: false }),
      result('discord', false, { protocol: 'TLS 1.2' }),
    ];
    expect(serviceVerdict(results, 'discord')).toBe('available');
  });

  it('requires all enabled services', () => {
    const results = [result('discord', true), result('youtube', true), result('svc-1', false)];
    expect(allServicesAvailable(results, ['discord', 'youtube'])).toBe(true);
    expect(allServicesAvailable(results, ['discord', 'youtube', 'svc-1'])).toBe(false);
    expect(allServicesAvailable(results, ['youtube'])).toBe(true);
  });

  it('never succeeds without enabled services or without results', () => {
    expect(allServicesAvailable([result('discord', true)], [])).toBe(false);
    expect(allServicesAvailable([], ['discord'])).toBe(false);
  });
});
