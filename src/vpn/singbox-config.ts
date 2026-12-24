/**
 * Builds the sing-box configuration (schema of sing-box 1.12+) for a VLESS profile with per-program rules.
 *
 * - `blockedApps`  -> `action: reject` by `process_path_regex` (first rule: a blocked program gets nothing, not even DNS);
 * - `bypassApps`   -> `outbound: direct` by `process_path_regex`, and its DNS goes through the system resolver;
 * - mode `all`: everything else goes to the VLESS outbound; private networks stay direct;
 * - mode `selected`: only `selectedApps` go to the VLESS outbound. macOS keeps system DNS. On Windows all DNS
 *   goes through the tunnel: Windows resolves names in the DNS Client service (svchost.exe), not in the program, so
 *   DNS cannot be split by program without leaking the names of the selected ones.
 *
 * Paths come from `normalizeAppPath` and are matched as whole-path, escaped, case-insensitive regular expressions
 * (`(?i)^...$`): Windows paths are case-insensitive, and an exact `process_path` would miss a different folder casing.
 */
import { isIPv4 } from 'node:net';
import { isMacBundle } from '../shared/vpn';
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
  ciscoAddress?: string;
  /** macOS uses the system utun name and matches executables within app bundles. */
  macos?: boolean;
}

/** A password-protected local HTTP proxy the watchdog uses to test the tunnel; it always routes to the VLESS outbound. */
export interface SingBoxProbe {
  port: number;
  username: string;
  password: string;
}

type Json = Record<string, unknown>;

// Match the complete Windows path, including any variation in drive or folder casing.
function processPatterns(paths: readonly string[] = [], macos = false): string[] {
  return (macos ? paths.filter(isMacBundle) : paths).flatMap((path) => {
    const escaped = path.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
    if (!macos) return ['(?i)^' + escaped + '$'];
    // Safari on Sequoia uses a separate networking service. Never match the shared WKWebView helper.
    if (path === '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app') {
      // The same executable can be reported under the system symlink or its Preboot target.
      const root = '^/System/(Volumes/Preboot/)?Cryptexes/App/System/';
      return [
        root + 'Applications/Safari\\.app/Contents/.*$',
        root +
          'Library/StagedFrameworks/Safari/WebKit\\.framework/Versions/A/XPCServices/com\\.apple\\.WebKit\\.Networking\\.xpc/Contents/MacOS/com\\.apple\\.WebKit\\.Networking$',
      ];
    }
    return ['^' + escaped + '/Contents/.*$'];
  });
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

function vlessOutbound(profile: VlessProfile): Json {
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

  return outbound;
}

export function buildSingBoxConfig(profile: VlessProfile | null, rules: SingBoxRules, probe?: SingBoxProbe): Json {
  const macos = rules.macos === true;
  const selected = rules.routingMode === 'selected' ? processPatterns(rules.selectedApps, macos) : [];
  const selectedMode = rules.routingMode === 'selected';
  const systemDns = macos && selectedMode;
  const blocked = processPatterns(rules.blockedApps, macos);
  const bypass = selectedMode ? [] : processPatterns(rules.bypassApps, macos);
  const cisco = processPatterns(rules.ciscoApps, macos);
  const macCisco =
    /^utun[0-9]+$/.test(rules.ciscoAdapter ?? '') &&
    isIPv4(rules.ciscoAddress ?? '') &&
    rules.ciscoAddress !== '0.0.0.0';
  const adapter = cisco.length && (!macos || macCisco) ? rules.ciscoAdapter?.trim() : undefined;
  const hasProcessRules = blocked.length > 0 || bypass.length > 0 || selected.length > 0 || cisco.length > 0;

  if (!profile && (!systemDns || rules.selectedApps?.length || probe))
    throw new Error('Без профиля доступны только локальные правила Sandbox на Mac.');
  const outbound = profile ? vlessOutbound(profile) : null;
  const dnsRules: Json[] = profile ? [{ domain: [profile.host], action: 'route', server: 'dns-direct' }] : [];
  if (blocked.length) dnsRules.unshift({ process_path_regex: blocked, action: 'reject' });
  if (bypass.length) dnsRules.push({ process_path_regex: bypass, action: 'route', server: 'dns-direct' });

  const routeRules: Json[] = [];
  // Blocked programs first: nothing of theirs may reach the sniffing, DNS or proxy rules below.
  if (blocked.length) routeRules.push({ process_path_regex: blocked, action: 'reject' });
  if (probe) routeRules.push({ inbound: ['probe-in'], action: 'route', outbound: 'proxy' });
  // Corporate destinations are often private. Never fall through to direct/VLESS without a live adapter.
  if (adapter)
    routeRules.push({
      process_path_regex: cisco,
      ...(macos ? { ip_version: 4 } : {}),
      action: 'route',
      outbound: 'cisco',
    });
  // A Mac utun number can be recycled. Only use the family pinned to Cisco's current source address.
  if (cisco.length && (!adapter || macos)) routeRules.push({ process_path_regex: cisco, action: 'reject' });
  // Standard DNS needs no inspection. Keep DNS detection on other ports without parsing TLS, HTTP or QUIC.
  // macOS resolves names in a shared service. Split routing must not require a working VPN for unrelated apps.
  if (!systemDns)
    routeRules.push(
      { port: 53, action: 'hijack-dns' },
      { action: 'sniff', sniffer: ['dns'] },
      { protocol: 'dns', action: 'hijack-dns' },
    );
  if (bypass.length) routeRules.push({ process_path_regex: bypass, action: 'route', outbound: 'direct' });
  routeRules.push({ ip_is_private: true, action: 'route', outbound: 'direct' });
  if (selected.length) routeRules.push({ process_path_regex: selected, action: 'route', outbound: 'proxy' });

  return {
    log: { level: 'warn', timestamp: true },
    dns: {
      servers: [
        ...(profile ? [{ type: 'https', tag: 'dns-remote', server: '1.1.1.1', detour: 'proxy' }] : []),
        { type: 'local', tag: 'dns-direct' },
      ],
      rules: dnsRules,
      final: systemDns ? 'dns-direct' : 'dns-remote',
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
        ...(systemDns ? { dns_mode: 'disabled' } : {}),
        // Windows: also stops the DNS Client from asking the physical adapters' servers in parallel (a name leak).
        strict_route: !macos && selectedMode,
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
      ...(outbound ? [outbound] : []),
      { type: 'direct', tag: 'direct' },
      ...(adapter
        ? [
            {
              type: 'direct',
              tag: 'cisco',
              bind_interface: adapter,
              ...(macos ? { inet4_bind_address: rules.ciscoAddress } : {}),
            },
          ]
        : []),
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
