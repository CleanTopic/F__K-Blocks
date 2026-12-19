import { describe, expect, it } from 'vitest';
import { availableDonateIds, normalizeDonateUrl, resolveDonateUrl, DONATE_LINKS } from './donate';

describe('normalizeDonateUrl', () => {
  it('accepts valid links and normalises them', () => {
    expect(normalizeDonateUrl('boosty', 'https://boosty.to/author')).toBe('https://boosty.to/author');
    expect(normalizeDonateUrl('donationAlerts', 'https://www.donationalerts.com/r/author')).toBe(
      'https://www.donationalerts.com/r/author',
    );
  });

  it.each([
    ['boosty', ''],
    ['boosty', 'http://boosty.to/author'],
    ['boosty', 'https://boosty.to.evil.com/author'],
    ['boosty', 'https://boosty.to@evil.com/author'],
    ['boosty', 'https://user:pass@boosty.to/author'],
    ['boosty', 'https://boosty.to:8443/author'],
    ['boosty', 'https://boosty.to/'],
    ['boosty', 'https://boosty.to'],
    ['boosty', 'https://boosty.to\\@evil.com/'],
    ['boosty', 'https://boosty.to/a b'],
    ['boosty', 'https://www.donationalerts.com/r/author'],
    ['boosty', 'javascript:alert(1)'],
    ['donationAlerts', 'https://www.donationalerts.com/'],
    ['donationAlerts', 'https://www.donationalerts.com/r/'],
    ['donationAlerts', 'https://donationalerts.com/r/author'],
    ['donationAlerts', 'https://www.donationalerts.com.evil.com/r/author'],
    ['donationAlerts', 'https://evil.com/https://www.donationalerts.com/r/author'],
    ['donationAlerts', 'https://boosty.to/author'],
  ] as const)('rejects %s %s', (id, url) => {
    expect(normalizeDonateUrl(id, url)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(normalizeDonateUrl('boosty', 42)).toBeNull();
    expect(normalizeDonateUrl('boosty', null)).toBeNull();
  });
});

describe('availableDonateIds / resolveDonateUrl', () => {
  it('shipped links are either empty or valid', () => {
    for (const url of Object.values(DONATE_LINKS)) {
      if (url !== '') expect(url.startsWith('https://')).toBe(true);
    }
  });

  it('hides everything when links are empty', () => {
    expect(availableDonateIds({ boosty: '', donationAlerts: '' })).toEqual([]);
  });

  it('lists only valid links', () => {
    expect(availableDonateIds({ boosty: 'https://boosty.to/a', donationAlerts: 'http://x' })).toEqual(['boosty']);
  });

  it('refuses unknown ids', () => {
    const links = { boosty: 'https://boosty.to/a', donationAlerts: '' };
    expect(resolveDonateUrl('boosty', links)).toBe('https://boosty.to/a');
    expect(resolveDonateUrl('evil', links)).toBeNull();
    expect(resolveDonateUrl('__proto__', links)).toBeNull();
    expect(resolveDonateUrl('https://evil.com', links)).toBeNull();
    expect(resolveDonateUrl(undefined, links)).toBeNull();
    expect(resolveDonateUrl('donationAlerts', links)).toBeNull();
  });
});
