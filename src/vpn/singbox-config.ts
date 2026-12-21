/**
 * Builds the sing-box configuration (schema of sing-box 1.12+) for a VLESS profile with per-program rules.
 *
 * - `blockedApps`  -> `action: reject` by `process_path` (first rule: a blocked program gets nothing, not even DNS);
 * - `bypassApps`   -> `outbound: direct` by `process_path`, and its DNS goes through the system resolver;
 * - mode `all`: everything else goes to the VLESS outbound; private networks stay direct;
 * - mode `selected`: only `selectedApps` go to the VLESS outbound, the rest (and private networks) is direct. All DNS
 *   goes through the tunnel: Windows resolves names in the DNS Client service (svchost.exe), not in the program, so
 *   DNS cannot be split by program without leaking the names of the selected ones.
 *
 * Paths come from `normalizeAppPath` and are matched exactly. Windows paths are case-insensitive, so both the
 * stored spelling and a lower-cased one are listed (sing-box compares the strings as they are).
 */
import { appKey } from '../shared/vpn';
import type { VlessProfile } from './vless';

export const TUN_INTERFACE_NAME = 'fkb-vpn';
export const TUN_ADDRESS = ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'] as const;

export interface SingBoxRules {
  bypassApps: readonly string[];
  blockedApps: readonly string[];
  /** Defaults to `all`. */
  routingMode?: 'all' | 'selected';
  selectedApps?: readonly string[];
  ciscoApps?: readonly string[];
  ciscoAdapter?: string;
  /**
   * macOS: the tunnel device is named by the system (utunN), strict routing and per-program rules do not exist there,
   * so the whole machine goes through the tunnel and nothing else is configured.
   */
  macos?: boolean;
}

/** A password-protected local HTTP proxy the watchdog uses to test the tunnel; it always routes to the VLESS outbound. */
export interface SingBoxProbe {
  port: number;
  username: string;
  password: string;
}

type Json = Record<string, unknown>;

function pathVariants(paths: readonly string[]): string[] {
  const out: string[] = [];
  for (const path of paths) for (const variant of [path, appKey(path)]) if (!out.includes(variant)) out.push(variant);
  return out;
}

// Match the complete Windows path, including any variation in drive or folder casing.
function processPatterns(paths: readonly string[] = []): string[] {
  return paths.map((path) => '(?i)^' + path.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + '$');
}

function tlsSettings(profile: VlessProfile): Json | undefined {
  if (profile.security === 'none') return undefined;
  const tls: Json = { enabled: true };
  if (profile.sni) tls.server_name = profile.sni;
  if (profile.alpn.length) tls.alpn = profile.alpn;
  if (profile.fingerprint) tls.utls = { enabled: true, fingerprint: profile.fingerprint };
  if (profile.security === 'reality' && profile.publicKey)
    tls.reality = { enabled: true, public_key: profile.publicKey, short_id: profile.shortId };
  return tls;
}

function transportSettings(profile: VlessProfile): Json | undefined {
  const transport = profile.transport;
  switch (transport.type) {
    case 'tcp':
      return undefined;
    case 'ws':
      return {
        type: 'ws',
        path: transport.path,
        ...(transport.host ? { headers: { Host: transport.host } } : {}),
      };
    case 'httpupgrade':
      return { type: 'httpupgrade', path: transport.path, ...(transport.host ? { host: transport.host } : {}) };
    case 'grpc':
      return { type: 'grpc', service_name: transport.serviceName };
  }
}

export function buildSingBoxConfig(profile: VlessProfile, rules: SingBoxRules, probe?: SingBoxProbe): Json {
  const macos = rules.macos === true;
  const selectedMode = !macos && rules.routingMode === 'selected';
  const blocked = macos ? [] : pathVariants(rules.blockedApps);
  // Only the list of the current mode takes part: `bypass` is meaningless when everything else is direct anyway.
  const bypass = selectedMode || macos ? [] : pathVariants(rules.bypassApps);
  const selected = selectedMode ? processPatterns(rules.selectedApps) : [];
  const cisco = macos ? [] : processPatterns(rules.ciscoApps);
  const adapter = cisco.length ? rules.ciscoAdapter?.trim() : undefined;
  const hasProcessRules = blocked.length > 0 || bypass.length > 0 || selected.length > 0 || cisco.length > 0;

  const outbound: Json = {
    type: 'vless',
    tag: 'proxy',
    server: profile.host,
    server_port: profile.port,
    uuid: profile.uuid,
    ...(profile.flow ? { flow: profile.flow } : {}),
    packet_encoding: 'xudp',
  };
  const tls = tlsSettings(profile);
  if (tls) outbound.tls = tls;
  const transport = transportSettings(profile);
  if (transport) outbound.transport = transport;

  const dnsRules: Json[] = [{ domain: [profile.host], action: 'route', server: 'dns-direct' }];
  if (blocked.length) dnsRules.unshift({ process_path: blocked, action: 'reject' });
  if (bypass.length) dnsRules.push({ process_path: bypass, action: 'route', server: 'dns-direct' });

  const routeRules: Json[] = [];
  // Blocked programs first: nothing of theirs may reach the sniffing, DNS or proxy rules below.
  if (blocked.length) routeRules.push({ process_path: blocked, action: 'reject' });
  if (probe) routeRules.push({ inbound: ['probe-in'], action: 'route', outbound: 'proxy' });
  // Corporate destinations are often private. Never fall through to direct/VLESS without a live adapter.
  if (cisco.length)
    routeRules.push(
      adapter
        ? { process_path_regex: cisco, action: 'route', outbound: 'cisco' }
        : { process_path_regex: cisco, action: 'reject' },
    );
  // Standard DNS needs no inspection. Keep DNS detection on other ports without parsing TLS, HTTP or QUIC.
  routeRules.push(
    { port: 53, action: 'hijack-dns' },
    { action: 'sniff', sniffer: ['dns'] },
    { protocol: 'dns', action: 'hijack-dns' },
  );
  if (bypass.length) routeRules.push({ process_path: bypass, action: 'route', outbound: 'direct' });
  routeRules.push({ ip_is_private: true, action: 'route', outbound: 'direct' });
  if (selected.length) routeRules.push({ process_path_regex: selected, action: 'route', outbound: 'proxy' });

  return {
    log: { level: 'warn', timestamp: true },
    dns: {
      servers: [
        { type: 'https', tag: 'dns-remote', server: '1.1.1.1', detour: 'proxy' },
        { type: 'local', tag: 'dns-direct' },
      ],
      rules: dnsRules,
      final: 'dns-remote',
      strategy: 'ipv4_only',
    },
    inbounds: [
      {
        type: 'tun',
        tag: 'tun-in',
        ...(macos ? {} : { interface_name: TUN_INTERFACE_NAME }),
        address: [...TUN_ADDRESS],
        mtu: 1400,
        auto_route: true,
        // Windows: also stops the DNS Client from asking the physical adapters' servers in parallel (a name leak).
        strict_route: selectedMode,
        stack: 'mixed',
      },
      ...(probe
        ? [
            {
              type: 'mixed',
              tag: 'probe-in',
              listen: '127.0.0.1',
              listen_port: probe.port,
              users: [{ username: probe.username, password: probe.password }],
            },
          ]
        : []),
    ],
    outbounds: [
      outbound,
      { type: 'direct', tag: 'direct' },
      ...(adapter ? [{ type: 'direct', tag: 'cisco', bind_interface: adapter }] : []),
    ],
    route: {
      rules: routeRules,
      final: selectedMode ? 'direct' : 'proxy',
      auto_detect_interface: true,
      default_domain_resolver: 'dns-direct',
      // Needed for process_path rules; harmless when there are none.
      find_process: hasProcessRules,
    },
  };
}

export function serializeSingBoxConfig(config: Json): string {
  return JSON.stringify(config, null, 2);
}
