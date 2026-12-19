import { describe, expect, it } from 'vitest';
import { complementRanges, formatAddress, parseAddress, parseCidr } from './ip-ranges';

describe('ip ranges', () => {
  it('round-trips IPv4 and IPv6 addresses', () => {
    expect(formatAddress(parseAddress('172.19.0.1', 4)!, 4)).toBe('172.19.0.1');
    expect(formatAddress(parseAddress('fdfe:dcba:9876::1', 6)!, 6)).toBe('fdfe:dcba:9876:0:0:0:0:1');
    expect(formatAddress(parseAddress('::', 6)!, 6)).toBe('0:0:0:0:0:0:0:0');
    expect(parseAddress('1.2.3', 4)).toBeNull();
    expect(parseAddress('256.0.0.1', 4)).toBeNull();
    expect(parseAddress('1::2::3', 6)).toBeNull();
    expect(parseAddress('1.2.3.4', 6)).toBeNull();
  });

  it('parses CIDR blocks and rejects broken ones', () => {
    expect(parseCidr('10.0.0.0/8', 4)).toEqual([0x0a000000n, 0x0affffffn]);
    expect(parseCidr('10.1.2.3/8', 4)).toEqual([0x0a000000n, 0x0affffffn]);
    expect(parseCidr('10.0.0.0/33', 4)).toBeNull();
    expect(parseCidr('10.0.0.0/8/1', 4)).toBeNull();
    expect(parseCidr('10.0.0.0/x', 4)).toBeNull();
  });

  it('lists everything except the given addresses', () => {
    expect(complementRanges(['172.19.0.1'], 4)).toEqual(['0.0.0.0-172.19.0.0', '172.19.0.2-255.255.255.255']);
    expect(complementRanges([], 4)).toEqual(['0.0.0.0-255.255.255.255']);
    expect(complementRanges(['0.0.0.0/0'], 4)).toEqual([]);
    expect(complementRanges(['0.0.0.0', '255.255.255.255'], 4)).toEqual(['0.0.0.1-255.255.255.254']);
  });

  it('merges overlapping and unordered inputs', () => {
    expect(complementRanges(['10.0.0.0/8', '10.5.0.0/16', '9.0.0.0/8'], 4)).toEqual([
      '0.0.0.0-8.255.255.255',
      '11.0.0.0-255.255.255.255',
    ]);
  });

  it('works for IPv6', () => {
    expect(complementRanges(['fdfe:dcba:9876::1'], 6)).toEqual([
      '0:0:0:0:0:0:0:0-fdfe:dcba:9876:0:0:0:0:0',
      'fdfe:dcba:9876:0:0:0:0:2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    ]);
  });

  it('throws on a malformed address instead of building a rule from it', () => {
    expect(() => complementRanges(['not-an-ip'], 4)).toThrow();
  });
});
