import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStrategies } from './strategies';
import { hostlistContent, HOSTLIST_FILE_NAMES, writeHostlists } from './hostlists';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
const tempDir = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hostlists Тест '));
  dirs.push(dir);
  return dir;
};
const plan = {
  tlsDomains: ['discord.com', 'steampowered.com'],
  quicDomains: ['youtube.com', 'steampowered.com'],
  excludeDomains: ['gosuslugi.ru'],
};

describe('hostlistContent', () => {
  it('writes one domain per line with LF endings and a final newline', () => {
    expect(hostlistContent(['a.com', 'b.org'])).toBe('a.com\nb.org\n');
    expect(hostlistContent([])).toBe('');
  });

  it.each(['a.com\nb.com', 'A.com', ' a.com', 'a.com\r', '--flag', 'https://a.com', 'a b.com', '*.a.com', ''])(
    'refuses to write %j',
    (value) => {
      expect(() => hostlistContent([value])).toThrow();
    },
  );
});

describe('writeHostlists', () => {
  it('creates the files and returns absolute paths', async () => {
    const dir = path.join(await tempDir(), 'nested');
    const files = await writeHostlists(dir, plan);
    expect(files).toEqual({
      youtube: path.join(dir, HOSTLIST_FILE_NAMES.youtube),
      tls: path.join(dir, HOSTLIST_FILE_NAMES.tls),
      quic: path.join(dir, HOSTLIST_FILE_NAMES.quic),
      exclude: path.join(dir, HOSTLIST_FILE_NAMES.exclude),
    });
    expect(await readFile(files.tls, 'utf8')).toBe('discord.com\nsteampowered.com\n');
    expect(await readFile(files.youtube, 'utf8')).toBe('');
    expect(await readFile(files.quic, 'utf8')).toBe('youtube.com\nsteampowered.com\n');
    expect(await readFile(files.exclude!, 'utf8')).toBe('gosuslugi.ru\n');
  });

  it('separates YouTube TLS from Discord and custom domains', async () => {
    const files = await writeHostlists(await tempDir(), {
      ...plan,
      tlsDomains: ['discord.com', 'youtube.com', 'example.org', 'googlevideo.com'],
    });
    expect(await readFile(files.youtube, 'utf8')).toBe('youtube.com\ngooglevideo.com\n');
  });
  it('removes a stale exclude file and returns null when there are no exclusions', async () => {
    const dir = await tempDir();
    await writeHostlists(dir, plan);
    const files = await writeHostlists(dir, { ...plan, excludeDomains: [] });
    expect(files.exclude).toBeNull();
    await expect(stat(path.join(dir, HOSTLIST_FILE_NAMES.exclude))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('overwrites previous content', async () => {
    const dir = await tempDir();
    await writeFile(path.join(dir, HOSTLIST_FILE_NAMES.tls), 'old.example\n');
    const files = await writeHostlists(dir, plan);
    expect(await readFile(files.tls, 'utf8')).not.toContain('old.example');
  });

  it('writes nothing when an entry is invalid', async () => {
    const dir = await tempDir();
    await expect(writeHostlists(dir, { ...plan, excludeDomains: ['ok.com', 'bad\nline'] })).rejects.toThrow();
    await expect(stat(path.join(dir, HOSTLIST_FILE_NAMES.tls))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses relative directories and empty include lists', async () => {
    await expect(writeHostlists('relative/dir', plan)).rejects.toThrow(TypeError);
    await expect(writeHostlists(await tempDir(), { ...plan, tlsDomains: [] })).rejects.toThrow();
  });
});

describe('engine arguments never carry user domains', () => {
  it('puts only generated file paths into argv', async () => {
    const dir = await tempDir();
    const files = await writeHostlists(dir, { ...plan, tlsDomains: [...plan.tlsDomains, 'secret-custom.example'] });
    const root = path.resolve('resources', 'zapret2');
    const args = buildStrategies(root, [], files).flatMap((strategy) => strategy.args);
    expect(args.join('\n')).not.toContain('secret-custom.example');
    expect(args.join('\n')).not.toContain('gosuslugi.ru');
    expect(args).toContain(`--hostlist=${files.tls}`);
    expect(args).toContain(`--hostlist-exclude=${files.exclude}`);
  });
});
