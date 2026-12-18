/**
 * Central tunables for timeouts, probe targets and strategy ports/domains.
 * Plain data only: no Electron or Node imports, so every process area can use it.
 */

/** Overall budget for one strategy-selection run (all strategies together). */
export const SELECTION_TIMEOUT_MS = 90_000;
/** Number of trailing engine log lines included in failure logs. */
export const ENGINE_LOG_TAIL_LINES = 20;

/** Per-request timeout of one network probe. */
export const PROBE_TIMEOUT_MS = 3000;
/** Maximum number of probes running at the same time. */
export const PROBE_CONCURRENCY = 6;
/** Response body cap while looking for a page signature. */
export const PROBE_MAX_BODY_BYTES = 64 * 1024;

/** Timeout for one filesystem operation of the local bundle diagnostics. */
export const DIAGNOSTIC_TIMEOUT_MS = 2500;

export interface ProbeTarget {
  service: string;
  hostname: string;
  /** Signature expected in the page title, used to reject captive-portal responses. */
  primary?: RegExp;
  pingOnly?: boolean;
}

/** Subset of the Flowseal standard target list, with no redirects or user input. */
export const PROBE_TARGETS: readonly ProbeTarget[] = [
  { service: 'Discord', hostname: 'discord.com', primary: /<title[^>]*>\s*discord\b/i },
  { service: 'Discord Gateway', hostname: 'gateway.discord.gg' },
  { service: 'Discord CDN', hostname: 'cdn.discordapp.com' },
  { service: 'Discord Updates', hostname: 'updates.discord.com' },
  { service: 'YouTube', hostname: 'www.youtube.com', primary: /<title[^>]*>\s*youtube\b/i },
  { service: 'YouTube Short', hostname: 'youtu.be' },
  { service: 'YouTube Image', hostname: 'i.ytimg.com' },
  { service: 'YouTube Video Redirect', hostname: 'redirector.googlevideo.com' },
  { service: 'Контроль Google', hostname: 'www.google.com' },
  { service: 'Контроль Cloudflare', hostname: 'www.cloudflare.com' },
  { service: 'Контроль DNS Cloudflare', hostname: '1.1.1.1', pingOnly: true },
  { service: 'Контроль DNS Google', hostname: '8.8.8.8', pingOnly: true },
];

/** Service names whose HTTP/1.1 probe decides whether a strategy counts as working. */
export const PRIMARY_SERVICES = { discord: 'Discord', youtube: 'YouTube' } as const;

/** Ports and domains used when building winws2 strategy arguments. */
export const TCP_PORTS = '443,2053,2083,2087,2096,8443';
export const QUIC_PORTS = '443';
export const DISCORD_VOICE_PORTS = '19294-19344,50000-50100';
export const UDP_PORTS = `${QUIC_PORTS},${DISCORD_VOICE_PORTS}`;
export const YOUTUBE_DOMAINS = 'youtube.com,youtube-nocookie.com,youtu.be,googlevideo.com';
export const DISCORD_DOMAINS = 'discord.com,discord.gg,discordapp.com,discordapp.net,discord.media';
export const TLS_DOMAINS = `${YOUTUBE_DOMAINS},${DISCORD_DOMAINS}`;
