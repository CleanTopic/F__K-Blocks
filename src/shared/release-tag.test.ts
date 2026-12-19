import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareVersions, isNewerVersion, parseLatestRelease, parseVersion } from './updates';

const root = path.resolve(__dirname, '..', '..');
const require_ = createRequire(import.meta.url);
const { parseReleaseTag, TAG_PATTERN } = require_(path.join(root, 'scripts', 'release-tag.cjs')) as {
  parseReleaseTag(tag: unknown): {
    tag: string;
    version: string;
    core: string;
    prerelease: boolean;
    channel: string | null;
  } | null;
  TAG_PATTERN: RegExp;
};

describe('release tags', () => {
  it('accepts final releases and beta/rc pre-releases', () => {
    expect(parseReleaseTag('v0.5.0')).toEqual({
      tag: 'v0.5.0',
      version: '0.5.0',
      core: '0.5.0',
      prerelease: false,
      channel: null,
    });
    expect(parseReleaseTag('v1.2.3-beta.1')).toMatchObject({
      version: '1.2.3-beta.1',
      core: '1.2.3',
      prerelease: true,
      channel: 'beta',
    });
    expect(parseReleaseTag('v1.2.3-rc.12')).toMatchObject({ version: '1.2.3-rc.12', prerelease: true, channel: 'rc' });
  });

  it.each([
    '0.5.0',
    'v0.5',
    'v0.5.0-',
    'v0.5.0-alpha.1',
    'v0.5.0-beta',
    'v0.5.0-beta.0',
    'v0.5.0-beta.01',
    'v0.5.0-beta.1.2',
    'v0.5.0-beta.1+build',
    'v0.5.0-rc1',
    'v70000.0.0',
    'v1.2.3\n',
    'v1.2.3-beta.1 ',
    '',
  ])('rejects %j', (tag) => {
    expect(parseReleaseTag(tag)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(parseReleaseTag(undefined)).toBeNull();
    expect(parseReleaseTag(5)).toBeNull();
  });

  it('every supported tag is a version the update check understands', () => {
    for (const tag of ['v1.0.0', 'v1.0.0-beta.3', 'v1.0.0-rc.1']) {
      const release = parseReleaseTag(tag)!;
      expect(parseVersion(release.version)?.prerelease).toBe(
        release.prerelease ? release.channel + tag.slice(-2) : null,
      );
    }
  });

  it('the CLI checks the tag against package.json', () => {
    const version = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;
    const run = (tag: string) =>
      execFileSync(process.execPath, [path.join(root, 'scripts', 'release-tag.cjs'), tag], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    const ok = run(`v${version}`);
    expect(ok).toContain(`version=${version}`);
    expect(ok).toContain(`prerelease=${version.includes('-')}`);
    expect(() => run('v0.0.1-beta.1')).toThrow(/does not match package\.json/);
    expect(() => run('v0.0.1-alpha.1')).toThrow(/Unsupported tag/);
  });

  it('package.json holds a version that packaging and tags accept', () => {
    const version = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;
    expect(parseReleaseTag(`v${version}`)).not.toBeNull();
  });

  it('CI, packaging and branding scripts use the same pre-release rule', () => {
    const ci = readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    const packaging = readFileSync(path.join(root, 'scripts', 'package-windows.ps1'), 'utf8');
    const branding = readFileSync(path.join(root, 'scripts', 'brand-version.ps1'), 'utf8');
    expect(ci).toContain('scripts/release-tag.cjs');
    expect(ci).toContain('--prerelease');
    expect(ci).not.toMatch(/\*-\*\)/); // the old "reject tags with a hyphen" guard
    for (const script of [packaging, branding]) expect(script).toContain('(-(beta|rc)\\.[1-9]\\d*)?');
    // FileVersion is numeric, ProductVersion (AssemblyInformationalVersion) is the full string.
    expect(branding).toContain('AssemblyInformationalVersion');
    expect(branding).toMatch(/\$fileVersion = "\$numericVersion\.0"/);
    expect(TAG_PATTERN.source).toContain('beta|rc');
  });
});

describe('update check and pre-releases', () => {
  it('ignores a pre-release published as "latest" or by tag', () => {
    const base = {
      draft: false,
      html_url: 'https://github.com/CleanTopic/F__K-Blocks/releases/tag/v9.0.0',
      body: '',
    };
    expect(parseLatestRelease({ ...base, tag_name: 'v9.0.0-beta.1', prerelease: false })).toBeNull();
    expect(parseLatestRelease({ ...base, tag_name: 'v9.0.0', prerelease: true })).toBeNull();
    expect(parseLatestRelease({ ...base, tag_name: 'v9.0.0', prerelease: false })?.version).toBe('9.0.0');
  });

  it('a running pre-release is offered its final release, and not an older one', () => {
    expect(isNewerVersion('0.5.0', '0.5.0-beta.2')).toBe(true);
    expect(isNewerVersion('0.5.0', '0.5.0-rc.1')).toBe(true);
    expect(isNewerVersion('0.4.9', '0.5.0-beta.2')).toBe(false);
    expect(isNewerVersion('0.5.0', '0.5.0')).toBe(false);
    expect(compareVersions(parseVersion('0.5.0-beta.1')!, parseVersion('0.5.0-rc.1')!)).toBeLessThan(0);
  });
});
