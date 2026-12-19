/**
 * Builds the sing-box configuration (schema of sing-box 1.12+) for a VLESS profile with per-program rules.
 *
 * - `blockedApps`  -> `action: reject` by `process_path` (first rule: a blocked program gets nothing, not even DNS);
 * - `bypassApps`   -> `outbound: direct` by `process_path`, and its DNS goes through the system resolver;
 * - everything else goes to the VLESS outbound; private networks stay direct.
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
}

type Json = Record<string, unknown>;

function pathVariants(paths: readonly string[]): string[] {
  const out: string[] = [];
  for (const path of paths) for (const variant of [path, appKey(path)]) if (!out.includes(variant)) out.push(variant);
  return out;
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

export function buildSingBoxConfig(profile: VlessProfile, rules: SingBoxRules): Json {
  const blocked = pathVariants(rules.blockedApps);
  const bypass = pathVariants(rules.bypassApps);
  const hasProcessRules = blocked.length > 0 || bypass.length > 0;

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
  routeRules.push({ action: 'sniff' }, { protocol: 'dns', action: 'hijack-dns' });
  if (bypass.length) routeRules.push({ process_path: bypass, action: 'route', outbound: 'direct' });
  routeRules.push({ ip_is_private: true, action: 'route', outbound: 'direct' });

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
        interface_name: TUN_INTERFACE_NAME,
        address: [...TUN_ADDRESS],
        mtu: 1400,
        auto_route: true,
        strict_route: false,
        stack: 'mixed',
      },
    ],
    outbounds: [outbound, { type: 'direct', tag: 'direct' }],
    route: {
      rules: routeRules,
      final: 'proxy',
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
