import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const failures: { code: string; left: number } = { code: 'EBUSY', left: 0 };
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      if (failures.left > 0) {
        failures.left--;
        throw Object.assign(new Error('busy'), { code: failures.code });
      }
      return actual.rename(from, to);
    },
  };
});
import { writeFileAtomic } from './safe-write';

const dirs: string[] = [];
afterEach(async () => {
  failures.left = 0;
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'safe write '));
  dirs.push(dir);
  return dir;
}

describe('writeFileAtomic', () => {
  it('writes the file and leaves no temporary file behind', async () => {
    const dir = await tmp();
    await writeFileAtomic(path.join(dir, 'sub', 'a.txt'), 'hello');
    expect(await readFile(path.join(dir, 'sub', 'a.txt'), 'utf8')).toBe('hello');
    expect(await readdir(path.join(dir, 'sub'))).toEqual(['a.txt']);
  });

  it('retries a rename that fails with EBUSY or EPERM', async () => {
    const dir = await tmp();
    failures.left = 2;
    await writeFileAtomic(path.join(dir, 'a.txt'), 'x', [1, 1, 1]);
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('x');
  });

  it('gives up after the last retry and cleans the temporary file', async () => {
    const dir = await tmp();
    failures.left = 10;
    await expect(writeFileAtomic(path.join(dir, 'a.txt'), 'x', [1, 1])).rejects.toThrow('busy');
    expect(await readdir(dir)).toEqual([]);
  });

  it('refuses a symlinked or junctioned directory', async () => {
    const dir = await tmp();
    await mkdir(path.join(dir, 'real'));
    await symlink(path.join(dir, 'real'), path.join(dir, 'link'), 'junction');
    await expect(writeFileAtomic(path.join(dir, 'link', 'a.txt'), 'x')).rejects.toThrow();
    expect(await readdir(path.join(dir, 'real'))).toEqual([]);
  });

  it('does not follow a pre-planted link at a guessable temporary name', async () => {
    const dir = await tmp();
    await writeFile(path.join(dir, 'victim.txt'), 'safe');
    await symlink(path.join(dir, 'victim.txt'), path.join(dir, 'a.txt.tmp'));
    await writeFileAtomic(path.join(dir, 'a.txt'), 'new');
    expect(await readFile(path.join(dir, 'victim.txt'), 'utf8')).toBe('safe');
  });
});
