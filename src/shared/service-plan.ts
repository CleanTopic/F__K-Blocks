import {
  BUILTIN_SERVICES,
  CONTROL_SERVICE_ID,
  DISCORD_DOMAIN_LIST,
  MAX_PROBED_DOMAINS_PER_SERVICE,
  PROBE_TARGETS,
  YOUTUBE_DOMAIN_LIST,
  type ProbeTarget,
} from './config';
import type { AutoSearchMode, CustomService, UserSettings } from './contracts';
import { normalizeProbeUrl } from './domains';

export interface CheckedService {
  id: string;
  name: string;
}

/** Everything one strategy-selection run derives from the user settings. */
export interface ServicePlan {
  zapretApps?: readonly string[];
  zapretExcludedApps?: readonly string[];
  /** Enabled services that must all be available for a strategy to be accepted. */
  checked: CheckedService[];
  /** Probe targets: control targets, enabled built-ins and enabled custom services. */
  targets: ProbeTarget[];
  /** Hostlist for TLS profiles: every built-in and custom domain. */
  tlsDomains: string[];
  /** Hostlist for QUIC profiles: YouTube plus custom domains (Discord does not use QUIC). */
  quicDomains: string[];
  /** Domains the engine must leave alone. */
  excludeDomains: string[];
  /** How thorough the automatic search is. */
  autoSearch: AutoSearchMode;
}

const unique = (values: Iterable<string>): string[] => [...new Set(values)];

function customTargets(service: CustomService): ProbeTarget[] {
  const targets: ProbeTarget[] = [];
  const seen = new Set<string>();
  const add = (hostname: string, scheme: 'http' | 'https', path: string) => {
    if (seen.has(hostname) || targets.length >= MAX_PROBED_DOMAINS_PER_SERVICE) return;
    seen.add(hostname);
    targets.push({
      serviceId: service.id,
      service: service.name,
      hostname,
      decisive: true,
      reachOnly: true,
      scheme,
      path,
    });
  };
  if (service.url) {
    const parsed = normalizeProbeUrl(service.url, service.domains);
    if (parsed.ok) add(parsed.hostname, parsed.scheme, parsed.path);
  }
  for (const domain of service.domains) add(domain, 'https', '/');
  return targets;
}

export function buildServicePlan(settings: UserSettings): ServicePlan {
  const enabledBuiltins = BUILTIN_SERVICES.filter(({ id }) => settings.builtin[id]);
  const enabledCustom = settings.services.filter((service) => service.enabled);

  const checked: CheckedService[] = [
    ...enabledBuiltins.map(({ id, name }) => ({ id, name })),
    ...enabledCustom.map(({ id, name }) => ({ id, name })),
  ];
  const targets: ProbeTarget[] = [
    ...PROBE_TARGETS.filter(
      (target) => target.serviceId === CONTROL_SERVICE_ID || enabledBuiltins.some(({ id }) => id === target.serviceId),
    ),
    ...enabledCustom.flatMap(customTargets),
  ];
  // Switching a check off never removes bypass: every service domain stays in the hostlists.
  const customDomains = settings.services.flatMap((service) => service.domains);
  return {
    ...(settings.zapretApps?.length ? { zapretApps: settings.zapretApps } : {}),
    checked,
    targets,
    tlsDomains: unique([...YOUTUBE_DOMAIN_LIST, ...DISCORD_DOMAIN_LIST, ...customDomains]),
    quicDomains: unique([...YOUTUBE_DOMAIN_LIST, ...customDomains]),
    excludeDomains: unique(settings.exclusions),
    autoSearch: settings.autoSearch,
  };
}
