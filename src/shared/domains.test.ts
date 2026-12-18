import { describe, expect, it } from 'vitest';
import { isSameOrSubdomain, normalizeDomain, normalizeProbeUrl, splitDomainList } from './domains';

const ok = (input: string): string => {
  const result = normalizeDomain(input);
  if (!result.ok) throw new Error(`expected ${JSON.stringify(input)} to be valid: ${result.message}`);
  return result.domain;
};

describe('normalizeDomain: accepted input', () => {
  it('lower-cases and trims', () => {
    expect(ok('  Example.COM ')).toBe('example.com');
    expect(ok('Cdn.Steam-Static.com')).toBe('cdn.steam-static.com');
  });

  it('converts IDN to punycode', () => {
    expect(ok('пример.рф')).toBe('xn--e1afmkfd.xn--p1ai');
    expect(ok('bücher.example')).toBe('xn--bcher-kva.example');
    expect(ok('xn--e1afmkfd.xn--p1ai')).toBe('xn--e1afmkfd.xn--p1ai');
  });

  it('keeps digits and inner hyphens, and 63-character labels', () => {
    expect(ok('a-b-1.example.co.uk')).toBe('a-b-1.example.co.uk');
    expect(ok(`${'a'.repeat(63)}.com`)).toBe(`${'a'.repeat(63)}.com`);
  });
});

describe('normalizeDomain: malicious and malformed input', () => {
  const rejected: Array<[string, unknown]> = [
    ['empty', ''],
    ['blank', '   '],
    ['not a string (number)', 42],
    ['not a string (object)', { toString: () => 'example.com' }],
    ['null', null],
    ['undefined', undefined],
    ['scheme', 'https://example.com'],
    ['scheme without slashes', 'javascript:alert(1)'],
    ['protocol-relative', '//example.com'],
    ['path', 'example.com/path'],
    ['query', 'example.com?x=1'],
    ['fragment', 'example.com#x'],
    ['backslash', 'example.com\\evil'],
    ['port', 'example.com:8080'],
    ['userinfo', 'user@example.com'],
    ['wildcard', '*.example.com'],
    ['inner space', 'exa mple.com'],
    ['tab', 'example\t.com'],
    ['newline injection of a CLI flag', 'example.com\n--lua-init=@evil.lua'],
    ['carriage return', 'example.com\r\nevil.com'],
    ['argument-like', '--lua-init=@evil.lua'],
    ['leading dash', '-example.com'],
    ['label leading dash', 'a.-example.com'],
    ['label trailing dash', 'example-.com'],
    ['leading dot', '.example.com'],
    ['trailing dot', 'example.com.'],
    ['empty label', 'example..com'],
    ['underscore', 'ex_ample.com'],
    ['single label', 'localhost'],
    ['single label with letters', 'intranet'],
    ['reserved tld', 'printer.local'],
    ['reserved tld localhost', 'app.localhost'],
    ['IPv4', '192.168.0.1'],
    ['IPv4 hex form', '0x7f.1'],
    ['IPv4 short form', '127.1'],
    ['IPv6', '[::1]'],
    ['IPv6 bare', '::1'],
    ['null byte', 'example.com\u0000.evil.com'],
    ['zero-width space', 'exa​mple.com'],
    ['right-to-left override', 'example‮.com'],
    ['emoji', '😀.example.com'],
    ['ideographic full stop', 'example。com'],
    ['percent encoding', 'example%2ecom'],
    ['comma list', 'a.com,b.com'],
    ['semicolon', 'a.com;b.com'],
    ['quote', 'a.com"'],
    ['shell metacharacters', 'a.com&calc'],
    ['label over 63 chars', `${'a'.repeat(64)}.com`],
    ['total over 253 chars', `${'a'.repeat(60)}.`.repeat(5) + 'com'],
    ['huge input', `${'a'.repeat(5000)}.com`],
    ['invalid punycode', 'xn--a.example.com'],
    ['numeric tld', 'example.123'],
  ];
  it.each(rejected)('rejects %s', (_name, input) => {
    expect(normalizeDomain(input).ok).toBe(false);
  });

  it('every accepted result is a plain lower-case ASCII hostname', () => {
    const candidates = ['Пример.РФ', 'a.com', 'EXAMPLE.org', 'ａｂｃ.example'];
    for (const candidate of candidates) {
      const result = normalizeDomain(candidate);
      if (result.ok) expect(result.domain).toMatch(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/);
    }
  });

  it('gives a helpful message for a pasted URL', () => {
    const result = normalizeDomain('https://example.com/');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('без');
  });
});

describe('splitDomainList', () => {
  it('splits on whitespace, commas and semicolons', () => {
    expect(splitDomainList('a.com, b.com;c.com\nd.com\t e.com')).toEqual(['a.com', 'b.com', 'c.com', 'd.com', 'e.com']);
    expect(splitDomainList('  \n ')).toEqual([]);
  });
});

describe('isSameOrSubdomain', () => {
  it('matches the domain and its subdomains only', () => {
    expect(isSameOrSubdomain('example.com', 'example.com')).toBe(true);
    expect(isSameOrSubdomain('a.b.example.com', 'example.com')).toBe(true);
    expect(isSameOrSubdomain('notexample.com', 'example.com')).toBe(false);
    expect(isSameOrSubdomain('example.com', 'a.example.com')).toBe(false);
  });
});

describe('normalizeProbeUrl', () => {
  const domains = ['example.com'];

  it('accepts https and http on the service domains', () => {
    expect(normalizeProbeUrl('https://Example.com/health?x=1', domains)).toMatchObject({
      ok: true,
      url: 'https://example.com/health?x=1',
      hostname: 'example.com',
      scheme: 'https',
      path: '/health?x=1',
    });
    expect(normalizeProbeUrl('http://www.example.com', domains)).toMatchObject({ ok: true, scheme: 'http', path: '/' });
    expect(normalizeProbeUrl('https://example.com:443/', domains)).toMatchObject({
      ok: true,
      url: 'https://example.com/',
    });
    expect(normalizeProbeUrl('http://example.com:80/', domains)).toMatchObject({ ok: true, scheme: 'http' });
  });

  it.each([
    ['ftp scheme', 'ftp://example.com/'],
    ['file scheme', 'file:///etc/passwd'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['no scheme', 'example.com/health'],
    ['custom port', 'https://example.com:8443/'],
    ['http on 443', 'http://example.com:443/'],
    ['credentials', 'https://user:pass@example.com/'],
    ['fragment', 'https://example.com/#x'],
    ['foreign domain', 'https://evil.com/'],
    ['lookalike suffix', 'https://notexample.com/'],
    ['lookalike prefix', 'https://example.com.evil.com/'],
    ['IP address', 'https://127.0.0.1/'],
    ['IPv6', 'https://[::1]/'],
    ['whitespace', 'https://example.com/a b'],
    ['newline', 'https://example.com/\nHost: evil'],
    ['backslash', 'https://example.com\\@evil.com/'],
    ['too long', `https://example.com/${'a'.repeat(400)}`],
  ])('rejects %s', (_name, url) => {
    expect(normalizeProbeUrl(url, domains).ok).toBe(false);
  });

  it('rejects non-string input', () => {
    expect(normalizeProbeUrl(123, domains).ok).toBe(false);
  });
});
