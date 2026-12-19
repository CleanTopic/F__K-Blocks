/**
 * Address ranges for the kill-switch firewall rules. Windows Firewall cannot say "everything except", so the rules
 * list the complement as ranges ("0.0.0.0-172.19.0.0"). Pure; inputs come from our own constants and validated profiles.
 */
import { isIpv6 } from './common';

export type Family = 4 | 6;
export type Range = readonly [bigint, bigint];

const BITS: Record<Family, bigint> = { 4: 32n, 6: 128n };

export function parseAddress(text: string, family: Family): bigint | null {
  if (family === 4) {
    const parts = text.split('.');
    if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return null;
    return parts.reduce((acc, part) => (acc << 8n) | BigInt(part), 0n);
  }
  if (!isIpv6(text) || text.includes('.')) return null;
  const [head, tail] = text.split('::');
  const groups = (part: string | undefined) => (part ? part.split(':') : []);
  const left = groups(head);
  const right = groups(tail);
  const fill = text.includes('::') ? 8 - left.length - right.length : 0;
  const all = [...left, ...Array<string>(fill).fill('0'), ...right];
  return all.length === 8 ? all.reduce((acc, group) => (acc << 16n) | BigInt(`0x${group}`), 0n) : null;
}

export function formatAddress(value: bigint, family: Family): string {
  if (family === 4) return [24n, 16n, 8n, 0n].map((shift) => String((value >> shift) & 0xffn)).join('.');
  return Array.from({ length: 8 }, (_, i) => ((value >> BigInt((7 - i) * 16)) & 0xffffn).toString(16)).join(':');
}

/** "addr" or "addr/len" -> the range it covers; null when malformed. */
export function parseCidr(text: string, family: Family): Range | null {
  const [address, length, extra] = text.split('/');
  if (extra !== undefined) return null;
  const value = parseAddress(address, family);
  if (value === null) return null;
  const bits = BITS[family];
  const prefix = length === undefined ? bits : /^\d{1,3}$/.test(length) ? BigInt(length) : -1n;
  if (prefix < 0n || prefix > bits) return null;
  const hostMask = (1n << (bits - prefix)) - 1n;
  return [value & ~hostMask, value | hostMask];
}

export const familyOf = (address: string): Family => (address.includes(':') ? 6 : 4);

/**
 * The ranges of the whole address space of `family` that `covered` does not touch, as firewall range strings.
 * `covered` entries are "addr" or "addr/len"; anything malformed throws (the caller feeds the result to a firewall).
 */
export function complementRanges(covered: readonly string[], family: Family): string[] {
  const ranges = covered.map((item) => {
    const range = parseCidr(item, family);
    if (!range) throw new TypeError('Недопустимый адрес для правила брандмауэра.');
    return range;
  });
  ranges.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const max = (1n << BITS[family]) - 1n;
  const out: string[] = [];
  let next = 0n;
  const emit = (from: bigint, to: bigint) => {
    if (from <= to) out.push(`${formatAddress(from, family)}-${formatAddress(to, family)}`);
  };
  for (const [start, end] of ranges) {
    if (start > next) emit(next, start - 1n);
    if (end + 1n > next) next = end + 1n;
  }
  if (next <= max) emit(next, max);
  return out;
}
