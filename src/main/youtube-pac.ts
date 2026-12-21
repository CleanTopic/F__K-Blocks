import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { normalizeDomain } from '../shared/domains';
import { MAC_PROXY_PORT } from '../engine/macos';

export const YOUTUBE_DOMAINS = [
  'youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
  'ytimg.com',
  'googlevideo.com',
  'yt3.ggpht.com',
  'youtubei.googleapis.com',
] as const;

function normalizedExclusions(exclusions: readonly string[]): string[] {
  if (!Array.isArray(exclusions) || exclusions.length > 1000) throw new TypeError('Invalid PAC exclusions.');
  return [
    ...new Set(
      exclusions.map((domain) => {
        // Accept harmless spelling differences (case, one trailing dot); anything else is still refused.
        const result = normalizeDomain(typeof domain === 'string' ? domain.replace(/\.$/, '') : domain);
        if (!result.ok) throw new TypeError('Invalid PAC exclusion domain.');
        return result.domain;
      }),
    ),
  ].sort();
}

/** Hosts that go through the proxy: YouTube plus the domains of every service the user bypasses (Discord, custom ones). */
function proxiedDomains(extra: readonly string[]): string[] {
  if (!Array.isArray(extra) || extra.length > 2000) throw new TypeError('Invalid PAC domains.');
  const result = new Set<string>(YOUTUBE_DOMAINS);
  for (const domain of extra) {
    const normalized = normalizeDomain(typeof domain === 'string' ? domain.replace(/\.$/, '') : domain);
    if (!normalized.ok) throw new TypeError('Invalid PAC domain.');
    result.add(normalized.domain);
  }
  return [...result].sort();
}

export function buildYoutubePac(
  exclusions: readonly string[],
  port: number = MAC_PROXY_PORT,
  domains: readonly string[] = [],
): string {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new TypeError('Invalid proxy port.');
  // Match suffixes by label, so even the longest exclusion list never gets scanned per request.
  const rules: Record<string, boolean> = {};
  for (const domain of proxiedDomains(domains)) rules[domain] = true;
  for (const domain of normalizedExclusions(exclusions)) rules[domain] = false;
  return `var fkbRules = ${JSON.stringify(rules)};
function FindProxyForURL(url, host) {
  var scheme = url.substring(0, url.indexOf(':')).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return 'DIRECT';
  host = host.toLowerCase();
  var youtube = false;
  var dot;
  while ((dot = host.indexOf('.')) !== -1) {
    var rule = fkbRules[host];
    if (rule === false) return 'DIRECT';
    if (rule === true) youtube = true;
    host = host.substring(dot + 1);
  }
  return youtube ? 'SOCKS5 127.0.0.1:${port}; SOCKS 127.0.0.1:${port}; DIRECT' : 'DIRECT';
}
`;
}

export async function startYoutubePac(
  exclusions: readonly string[],
  proxyPort: number = MAC_PROXY_PORT,
  domains: readonly string[] = [],
): Promise<{ url: string; close: () => Promise<void> }> {
  const pac = buildYoutubePac(exclusions, proxyPort, domains);
  const pathname = `/${randomBytes(16).toString('hex')}.pac`;
  const body = Buffer.from(pac, 'utf8');
  let expectedHost = '';
  const server = createServer((request, response) => {
    if (request.headers.host !== expectedHost || request.url !== pathname) {
      response.writeHead(404, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' }).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'application/x-ns-proxy-autoconfig; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      Pragma: 'no-cache',
      Expires: '0',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('Unable to bind local PAC server.');
  }
  expectedHost = `127.0.0.1:${address.port}`;
  let closed: Promise<void> | null = null;
  return {
    url: `http://127.0.0.1:${address.port}${pathname}`,
    close: () => {
      closed ??= new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
      return closed;
    },
  };
}
