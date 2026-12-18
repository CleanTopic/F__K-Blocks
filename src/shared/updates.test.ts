import { describe, expect, it } from 'vitest';
import {
  MAX_NOTES_LENGTH,
  RELEASE_URL_PREFIX,
  compareVersions,
  isNewerVersion,
  isReleaseUrl,
  normalizeRelease,
  parseLatestRelease,
  parseVersion,
} from './updates';

const url = `${RELEASE_URL_PREFIX}tag/v1.2.3`;
const response = (overrides: Record<string, unknown> = {}) => ({
  tag_name: 'v1.2.3',
  html_url: url,
  draft: false,
  prerelease: false,
  body: 'Notes',
  ...overrides,
});

describe('parseVersion', () => {
  it.each([
    ['1.2.3', { major: 1, minor: 2, patch: 3, prerelease: null }],
    ['v10.0.7', { major: 10, minor: 0, patch: 7, prerelease: null }],
    ['1.2.3-beta.1', { major: 1, minor: 2, patch: 3, prerelease: 'beta.1' }],
    ['1.2.3+build.5', { major: 1, minor: 2, patch: 3, prerelease: null }],
  ])('parses %s', (input, expected) => {
    expect(parseVersion(input)).toEqual(expected);
  });

  it.each(['', 'v1', '1.2', '1.2.3.4', 'latest', '1.2.x', 'v1.2.3 ; rm', '1.2.3-', `1.${'9'.repeat(30)}.0`, 5, null])(
    'rejects %j',
    (input) => {
      expect(parseVersion(input)).toBeNull();
    },
  );
});

describe('compareVersions / isNewerVersion', () => {
  it('compares numerically, not as strings', () => {
    expect(isNewerVersion('v0.10.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true);
    expect(isNewerVersion('0.2.1', '0.2.0')).toBe(true);
    expect(isNewerVersion('0.2.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.1.9', '0.2.0')).toBe(false);
  });

  it('puts a pre-release below its release', () => {
    expect(isNewerVersion('1.0.0', '1.0.0-rc.1')).toBe(true);
    expect(isNewerVersion('1.0.0-rc.1', '1.0.0')).toBe(false);
    const parse = (text: string) => parseVersion(text)!;
    expect(compareVersions(parse('1.0.0-beta'), parse('1.0.0-rc'))).toBeLessThan(0);
  });

  it('is false when either side is not a version', () => {
    expect(isNewerVersion('nightly', '1.0.0')).toBe(false);
    expect(isNewerVersion('2.0.0', 'dev')).toBe(false);
  });
});

describe('isReleaseUrl', () => {
  it.each([
    url,
    RELEASE_URL_PREFIX,
    `${RELEASE_URL_PREFIX}download/v1.2.3/F__K-Blocks-1.2.3-win-x64.zip`,
    `${RELEASE_URL_PREFIX}tag/v1.2.3?x=1#top`,
  ])('accepts %s', (value) => {
    expect(isReleaseUrl(value)).toBe(true);
  });

  it.each([
    'https://github.com/CleanTopic/F__K-Blocks/',
    'https://github.com/CleanTopic/F__K-Blocks/releases',
    'http://github.com/CleanTopic/F__K-Blocks/releases/tag/v1',
    'https://github.com/OtherOrg/F__K-BLOCKS/releases/tag/v1',
    'https://github.com/CleanTopic/F__K-Blocks-evil/releases/tag/v1',
    'https://github.com.evil.example/CleanTopic/F__K-Blocks/releases/',
    'https://evil.example/https://github.com/CleanTopic/F__K-Blocks/releases/',
    'https://user:pass@github.com/CleanTopic/F__K-Blocks/releases/',
    `${RELEASE_URL_PREFIX}../../../evil/repo`,
    `${RELEASE_URL_PREFIX}%2e%2e/%2e%2e/evil`,
    `${RELEASE_URL_PREFIX}tag\\..\\..`,
    `${RELEASE_URL_PREFIX}tag/v1 2`,
    `${RELEASE_URL_PREFIX}tag/${'a'.repeat(400)}`,
    'javascript:alert(1)',
    'file:///etc/passwd',
    '',
    42,
    null,
    undefined,
  ])('rejects %j', (value) => {
    expect(isReleaseUrl(value)).toBe(false);
  });
});

describe('parseLatestRelease', () => {
  it('turns a normal response into a normalised release', () => {
    expect(parseLatestRelease(response())).toEqual({ version: '1.2.3', url, notes: 'Notes' });
  });

  it('accepts the canonical html_url that GitHub returns for CleanTopic/F__K-Blocks', () => {
    const canonical = 'https://github.com/CleanTopic/F__K-Blocks/releases/tag/v1.2.3';
    expect(parseLatestRelease(response({ html_url: canonical }))).toEqual({
      version: '1.2.3',
      url: canonical,
      notes: 'Notes',
    });
  });

  it('omits empty or non-string notes', () => {
    expect(parseLatestRelease(response({ body: '   ' }))).toEqual({ version: '1.2.3', url });
    expect(parseLatestRelease(response({ body: null }))).toEqual({ version: '1.2.3', url });
    expect(parseLatestRelease(response({ body: { x: 1 } }))).toEqual({ version: '1.2.3', url });
  });

  it('caps long notes and strips control characters', () => {
    const notes = parseLatestRelease(response({ body: `a\u0000b\u001b${'x'.repeat(5000)}` }))?.notes ?? '';
    expect(notes.length).toBeLessThanOrEqual(MAX_NOTES_LENGTH + 1);
    expect(notes.startsWith('abxxx')).toBe(true);
    expect(notes.endsWith('…')).toBe(true);
  });

  it.each([
    ['a draft', { draft: true }],
    ['a pre-release', { prerelease: true }],
    ['missing flags', { draft: undefined, prerelease: undefined }],
    ['a pre-release tag', { tag_name: 'v1.2.3-beta.1' }],
    ['a non-version tag', { tag_name: 'nightly' }],
    ['a numeric tag', { tag_name: 123 }],
    ['an overlong tag', { tag_name: `v1.2.3-${'a'.repeat(100)}` }],
    ['a foreign html_url', { html_url: 'https://evil.example/CleanTopic/F__K-Blocks/releases/tag/v1.2.3' }],
    ['a missing html_url', { html_url: undefined }],
  ])('rejects %s', (_label, overrides) => {
    expect(parseLatestRelease(response(overrides))).toBeNull();
  });

  it.each([null, undefined, 'text', 5, [], [response()]])('rejects a non-object payload %j', (payload) => {
    expect(parseLatestRelease(payload)).toBeNull();
  });
});

describe('normalizeRelease', () => {
  it('re-validates stored data', () => {
    expect(normalizeRelease({ version: 'v2.0.0', url })).toEqual({ version: '2.0.0', url });
    expect(normalizeRelease({ version: '2.0.0', url: 'https://evil.example/' })).toBeNull();
    expect(normalizeRelease({ version: '2.0.0-rc.1', url })).toBeNull();
    expect(normalizeRelease(null)).toBeNull();
  });
});
