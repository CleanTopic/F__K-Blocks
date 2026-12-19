/** Shared validators of the VPN profile parsers. Pure; every function treats its input as hostile. */

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };
export const fail = <T>(message: string): Parsed<T> => ({ ok: false, message });
export const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });

// Control characters are exactly what is being rejected here.
// eslint-disable-next-line no-control-regex
export const CONTROL = /[\u0000-\u001f\u007f]/;
export const MAX_PROFILE_NAME_LENGTH = 60;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

/** DNS name (ASCII only: IDN must be punycode) or IPv4 or bracket-less IPv6; returns it lower-cased. */
export function parseHost(input: string): string | null {
  if (!input || input.length > 253) return null;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(input)) {
    return input.split('.').every((part) => Number(part) <= 255 && String(Number(part)) === part) ? input : null;
  }
  if (input.includes(':')) return isIpv6(input) ? input.toLowerCase() : null;
  const labels = input.split('.');
  if (labels.length < 2 || labels.some((label) => !LABEL.test(label))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return input.toLowerCase();
}

export function isIpv6(input: string): boolean {
  if (!/^[0-9a-f:.]+$/i.test(input) || !input.includes(':')) return false;
  const doubles = input.split('::').length - 1;
  if (doubles > 1 || input.includes(':::')) return false;
  const groups = input.split(':');
  let count = 0;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    if (group === '') continue;
    if (i === groups.length - 1 && group.includes('.')) {
      if (parseHost(group) === null || !/^\d/.test(group)) return false;
      count += 2;
    } else if (/^[0-9a-f]{1,4}$/i.test(group)) count += 1;
    else return false;
  }
  return doubles === 1 ? count < 8 : count === 8;
}

export function parsePort(input: string | undefined): number | null {
  if (!input || !/^\d{1,5}$/.test(input)) return null;
  const port = Number(input);
  return port >= 1 && port <= 65535 ? port : null;
}

/** Strips control characters and collapses whitespace; falls back to `fallback` when nothing is left. */
export function cleanName(input: string | null | undefined, fallback: string): string {
  const name = (input ?? '')
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PROFILE_NAME_LENGTH)
    .trim();
  return name || fallback;
}

/** "host:port" for display; IPv6 hosts are bracketed. */
export const formatEndpoint = (host: string, port: number): string =>
  host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
