/**
 * Central tunables for timeouts, probe targets and strategy ports/domains.
 * Plain data only: no Electron or Node imports, so every process area can use it.
 */

/** Overall budget for one strategy-selection run (all strategies together). */
export const SELECTION_TIMEOUT_MS = 180_000;
/** Version of the bundled zapret2 (resources/zapret2/provenance.json; a test keeps the two in sync). */
export const ZAPRET2_VERSION = 'v1.0.4';

/**
 * Automatic strategy search (a port of the blockcheck2 algorithm, see docs/auto-strategy.md).
 * It starts only after every ready-made strategy failed and has its own budget, on top of SELECTION_TIMEOUT_MS.
 * Two modes: `fast` tries about forty TLS candidates, `full` every candidate blockcheck2 has that can work with a
 * hostlist (about five thousand for TLS): the fast ones first, then the rest of the core (160), then the extended ones.
 */
/** Upper bound of candidates of one protocol tried by one search (above the size of the full list). */
export const AUTO_STRATEGY_MAX_CANDIDATES = 20_000;
/**
 * Time budgets of one search by mode, in milliseconds. A failing candidate costs about 1.5-3 s (engine start until
 * its ready line, then the key requests, which fail early); the TLS stage of the quick mode (46 candidates) takes
 * 2-3 minutes, the whole full list (about 5200) 2.5-4.5 hours. A full search can be cancelled at any time and
 * shows the remaining time. HTTP and QUIC stages start only after a TLS strategy was found; they are soft budgets,
 * checked between candidates, and running out of one is not a failure.
 */
export const AUTO_STRATEGY_BUDGETS = {
  fast: { tlsMs: 360_000, httpMs: 150_000, quicMs: 90_000 },
  full: { tlsMs: 21_600_000, httpMs: 7_200_000, quicMs: 180_000 },
} as const;
/** Pause between starting the engine and probing a generated candidate, so winws2 can set its filter up. */
export const AUTO_STRATEGY_SETTLE_MS = 400;
/** The same pause when winws2 itself printed its "ready" line: only a moment for the Lua state to settle. */
export const AUTO_STRATEGY_READY_SETTLE_MS = 50;
/** TCP port of the HTTP profile of a generated strategy; the filter of the engine is extended by it. */
export const HTTP_PORT = '80';
/** Domains whose plain-HTTP side is probed by the search (they redirect to HTTPS), per built-in service. */
export const HTTP_PROBE_HOSTS: Readonly<Record<string, string>> = {
  discord: 'discord.com',
  youtube: 'www.youtube.com',
};
/** The QUIC probe target (a host with HTTP/3): YouTube is the only built-in service that uses QUIC. */
export const QUIC_PROBE_HOST = 'www.youtube.com';

/** Number of trailing engine log lines included in failure logs. */
export const ENGINE_LOG_TAIL_LINES = 20;

/** Per-request timeout of one network probe. */
export const PROBE_TIMEOUT_MS = 3000;
/** Shortest timeout of the quick screen of a search candidate (see main/screen-timeout.ts). */
export const PROBE_SCREEN_MIN_TIMEOUT_MS = 1200;
/** Maximum number of probes running at the same time. */
export const PROBE_CONCURRENCY = 6;
/** Response body cap while looking for a page signature. */
export const PROBE_MAX_BODY_BYTES = 64 * 1024;

/** Timeout for one filesystem operation of the local bundle diagnostics. */
export const DIAGNOSTIC_TIMEOUT_MS = 2500;

/** Service id shared by the control targets (offline detection, never decisive). */
export const CONTROL_SERVICE_ID = 'control';

export interface ProbeTarget {
  /** Id of the owning service: "discord", "youtube", a custom service id or "control". */
  serviceId: string;
  service: string;
  hostname: string;
  /** Signature expected in the page title, used to reject captive-portal responses. */
  primary?: RegExp;
  pingOnly?: boolean;
  /** The HTTP/1.1 result of this target decides whether its service counts as available. */
  decisive?: boolean;
  /** Custom services: any HTTP answer proves that the connection passes; only one HTTP probe is made. */
  reachOnly?: boolean;
  /** Custom services: scheme and request path of the probe (ports are always 80/443). */
  scheme?: 'http' | 'https';
  path?: string;
}

/** Subset of the Flowseal standard target list, with no redirects or user input. */
export const PROBE_TARGETS: readonly ProbeTarget[] = [
  {
    serviceId: 'discord',
    service: 'Discord',
    hostname: 'discord.com',
    primary: /<title[^>]*>\s*discord\b/i,
    decisive: true,
  },
  { serviceId: 'discord', service: 'Discord Gateway', hostname: 'gateway.discord.gg' },
  { serviceId: 'discord', service: 'Discord CDN', hostname: 'cdn.discordapp.com' },
  { serviceId: 'discord', service: 'Discord Updates', hostname: 'updates.discord.com' },
  {
    serviceId: 'youtube',
    service: 'YouTube',
    hostname: 'www.youtube.com',
    primary: /<title[^>]*>\s*youtube\b/i,
    decisive: true,
  },
  { serviceId: 'youtube', service: 'YouTube Short', hostname: 'youtu.be' },
  { serviceId: 'youtube', service: 'YouTube Image', hostname: 'i.ytimg.com' },
  { serviceId: 'youtube', service: 'YouTube Video Redirect', hostname: 'redirector.googlevideo.com' },
  { serviceId: CONTROL_SERVICE_ID, service: 'Контроль Google', hostname: 'www.google.com' },
  { serviceId: CONTROL_SERVICE_ID, service: 'Контроль Cloudflare', hostname: 'www.cloudflare.com' },
  { serviceId: CONTROL_SERVICE_ID, service: 'Контроль DNS Cloudflare', hostname: '1.1.1.1', pingOnly: true },
  { serviceId: CONTROL_SERVICE_ID, service: 'Контроль DNS Google', hostname: '8.8.8.8', pingOnly: true },
];

/** Ports and domains used when building winws2 strategy arguments. */
export const TCP_PORTS = '443,2053,2083,2087,2096,8443';
export const QUIC_PORTS = '443';
export const DISCORD_VOICE_PORTS = '19294-19344,50000-50100';
export const UDP_PORTS = `${QUIC_PORTS},${DISCORD_VOICE_PORTS}`;
export const YOUTUBE_DOMAIN_LIST: readonly string[] = [
  'youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
  'googlevideo.com',
  'ytimg.com',
  'youtubei.googleapis.com',
];
export const DISCORD_DOMAIN_LIST: readonly string[] = [
  'discord.com',
  'discord.gg',
  'discordapp.com',
  'discordapp.net',
  'discord.media',
];

/** Built-in services: bypassed always, checked unless the user switches the check off. */
export const BUILTIN_SERVICES = [
  { id: 'discord', name: 'Discord', domains: DISCORD_DOMAIN_LIST },
  { id: 'youtube', name: 'YouTube', domains: YOUTUBE_DOMAIN_LIST },
] as const;

/** Limits for user-supplied settings (enforced by the main process). */
export const MAX_CUSTOM_SERVICES = 20;
export const MAX_DOMAINS_PER_SERVICE = 20;
export const MAX_EXCLUSIONS = 100;
export const MAX_SERVICE_NAME_LENGTH = 40;
/** Domains of one custom service that are actually probed (all of them are still bypassed). */
export const MAX_PROBED_DOMAINS_PER_SERVICE = 3;
