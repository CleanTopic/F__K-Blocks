import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isAppUrl } from './navigation';

const index = path.resolve('/opt/app/out/renderer/index.html');
const fileUrl = pathToFileURL(index).href;

describe('isAppUrl', () => {
  it('accepts the renderer index file, with or without a hash', () => {
    expect(isAppUrl(fileUrl, index)).toBe(true);
    expect(isAppUrl(`${fileUrl}#/vpn`, index)).toBe(true);
  });

  it('rejects other files, queries and foreign schemes in production', () => {
    expect(isAppUrl(pathToFileURL('/etc/passwd').href, index)).toBe(false);
    expect(isAppUrl(`${fileUrl}?x=1`, index)).toBe(false);
    expect(isAppUrl(pathToFileURL('/opt/app/out/renderer/other.html').href, index)).toBe(false);
    expect(isAppUrl('https://example.com/', index)).toBe(false);
    expect(isAppUrl('not a url', index)).toBe(false);
  });

  it('compares the origin with the dev server, not a string prefix', () => {
    const dev = 'http://localhost:5173/';
    expect(isAppUrl('http://localhost:5173/index.html', index, dev)).toBe(true);
    expect(isAppUrl('http://localhost:5173.evil.example/', index, dev)).toBe(false);
    expect(isAppUrl('http://localhost:51730/', index, dev)).toBe(false);
    expect(isAppUrl(fileUrl, index, dev)).toBe(false);
  });
});
