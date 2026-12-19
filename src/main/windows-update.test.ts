import { it, expect, vi, afterEach } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { RELEASES_API_URL } from '../shared/updates';
import { downloadVerified, fetchGitHub, prepareUpdate, windowsAsset } from './windows-update';

const asset = {
  name: 'F__K-Blocks-v0.7.0-win-x64.zip',
  id: 42,
  size: 3,
  digest: 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
};
const release = {
  draft: false,
  prerelease: false,
  tag_name: 'v0.7.0',
  html_url: 'https://github.com/CleanTopic/F__K-Blocks/releases/tag/v0.7.0',
  assets: [asset],
};
const init = { signal: AbortSignal.timeout(10000), headers: {} };

afterEach(() => vi.unstubAllGlobals());

it('accepts only the exact newer Windows package and requires a SHA-256 digest', () => {
  expect(windowsAsset(release, '0.7.0', '0.6.0').url).toMatch(/assets\/42$/);
  for (const bad of [{ name: 'other.zip' }, { digest: null }, { id: '42' }, { size: -1 }]) {
    expect(() => windowsAsset({ ...release, assets: [{ ...asset, ...bad }] }, '0.7.0', '0.6.0')).toThrow();
  }
  expect(() => windowsAsset(release, '0.8.0', '0.6.0')).toThrow();
  expect(() => windowsAsset(release, '0.7.0', '0.7.0')).toThrow();
});

it('does not request credentials without opt-in or forward them on a redirect', async () => {
  const login = vi.fn(async () => 'test');
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/abc' } }),
    )
    .mockResolvedValueOnce(new Response());
  vi.stubGlobal('fetch', fetchMock);
  await fetchGitHub(RELEASES_API_URL, init, false, login);
  expect(login).not.toHaveBeenCalled();
  await expect(fetchGitHub('https://example.com', init, true, login)).rejects.toThrow();
  expect(login).not.toHaveBeenCalled();
  await fetchGitHub(windowsAsset(release, '0.7.0', '0.6.0').url, init, true, login);
  expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer test');
  expect(fetchMock.mock.calls[2][1].headers).toBeUndefined();
});

it('checks streamed bytes and rejects truncated, oversized and corrupt downloads', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'fkb-verification-'));
  try {
    const expected = windowsAsset(release, '0.7.0', '0.6.0');
    await downloadVerified(new Response('abc'), path.join(folder, 'ok'), expected);
    expect(await readFile(path.join(folder, 'ok'), 'utf8')).toBe('abc');
    for (const body of ['ab', 'abcd', 'bad'])
      await expect(downloadVerified(new Response(body), path.join(folder, body), expected)).rejects.toThrow();
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it.skipIf(process.env.FKB_TEST_RELEASE !== '1')(
  'downloads and stages the current release without executing it',
  async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'fkb-release-test-'));
    try {
      const result = await prepareUpdate(path.join(folder, 'old', 'F__K Blocks.exe'), '0.7.0', '0.6.0', true);
      expect(result).toBe(path.join(folder, 'F__K Blocks-0.7.0-win-x64', 'F__K Blocks.exe'));
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
  600000,
);
