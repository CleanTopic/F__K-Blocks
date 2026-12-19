import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IntegrityError, verifyPinnedFiles } from './integrity';
import { VPN_HASHES, ZAPRET2_HASHES } from './integrity.generated';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const sum = (text: string) => createHash('sha256').update(text).digest('hex');
async function dir() {
  const created = await mkdtemp(path.join(os.tmpdir(), 'integrity '));
  roots.push(created);
  return realpath(created);
}

describe('verifyPinnedFiles', () => {
  it('accepts files matching their pins, including nested ones', async () => {
    const root = await dir();
    await mkdir(path.join(root, 'lua'));
    await writeFile(path.join(root, 'a.exe'), 'A');
    await writeFile(path.join(root, 'lua', 'b.lua'), 'B');
    await expect(
      verifyPinnedFiles(root, { 'a.exe': sum('A'), 'lua/b.lua': sum('B') }, ['a.exe']),
    ).resolves.toBeUndefined();
  });

  it('rejects a modified file', async () => {
    const root = await dir();
    await writeFile(path.join(root, 'a.exe'), 'tampered');
    await expect(verifyPinnedFiles(root, { 'a.exe': sum('A') })).rejects.toThrow(IntegrityError);
  });

  it('rejects a missing file and a missing pin for the executable', async () => {
    const root = await dir();
    await writeFile(path.join(root, 'a.exe'), 'A');
    await expect(verifyPinnedFiles(root, { 'a.exe': sum('A'), 'gone.dll': sum('x') })).rejects.toThrow(/gone\.dll/);
    await expect(verifyPinnedFiles(root, {}, ['a.exe'])).rejects.toThrow(IntegrityError);
  });

  it.skipIf(process.platform === 'win32')('rejects a symlink that leaves the directory', async () => {
    const root = await dir();
    const other = await dir();
    await writeFile(path.join(other, 'a.exe'), 'A');
    await symlink(path.join(other, 'a.exe'), path.join(root, 'a.exe'));
    await expect(verifyPinnedFiles(root, { 'a.exe': sum('A') })).rejects.toThrow(IntegrityError);
  });
});

describe('embedded hashes', () => {
  it('pin winws2.exe and every Lua script of the bundle', () => {
    expect(Object.keys(ZAPRET2_HASHES)).toEqual(
      expect.arrayContaining(['winws2.exe', 'WinDivert.dll', 'WinDivert64.sys']),
    );
    expect(Object.keys(ZAPRET2_HASHES).some((file) => file.startsWith('lua/'))).toBe(true);
    for (const hash of [...Object.values(ZAPRET2_HASHES), ...Object.values(VPN_HASHES).flatMap(Object.values)])
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
