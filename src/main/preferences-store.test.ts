import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultSettings, defaultUpdatePreferences } from '../shared/settings';
import { defaultVpnSettings } from '../shared/vpn';
import { PreferencesStore } from './preferences-store';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function file(content?: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'prefs '));
  dirs.push(dir);
  const target = path.join(dir, 'sub', 'preferences.json');
  if (content !== undefined) {
    await writeFile(path.join(dir, 'preferences.json'), content);
    return path.join(dir, 'preferences.json');
  }
  return target;
}
const saved = async (target: string) => JSON.parse(await readFile(target, 'utf8')) as Record<string, unknown>;
const custom = { id: 'svc-1', name: 'Steam', domains: ['steampowered.com'], url: null, enabled: true };

describe('PreferencesStore', () => {
  it('returns defaults when the file does not exist', async () => {
    expect(await new PreferencesStore(await file()).read()).toEqual({
      enabled: true,
      lastStrategy: null,
      generatedStrategy: null,
      settings: defaultSettings(),
      updates: defaultUpdatePreferences(),
      vpn: defaultVpnSettings(),
    });
  });

  it('returns defaults for a corrupted file', async () => {
    expect((await new PreferencesStore(await file('{not json')).read()).settings).toEqual(defaultSettings());
  });

  it('migrates the old format on read and writes the new one on the next update', async () => {
    const target = await file(JSON.stringify({ enabled: false, lastStrategy: 'tls-split' }));
    const store = new PreferencesStore(target);
    expect(await store.read()).toEqual({
      enabled: false,
      lastStrategy: 'tls-split',
      generatedStrategy: null,
      settings: defaultSettings(),
      updates: defaultUpdatePreferences(),
      vpn: defaultVpnSettings(),
    });
    await store.update({ lastStrategy: 'balanced-fake' });
    expect(await saved(target)).toMatchObject({
      version: 5,
      enabled: false,
      lastStrategy: 'balanced-fake',
      settings: defaultSettings(),
    });
  });

  it('merges patches: saving settings keeps the strategy and vice versa', async () => {
    const target = await file();
    const store = new PreferencesStore(target);
    await store.update({ enabled: true, lastStrategy: 'tls-split' });
    await store.update({ settings: { ...defaultSettings(), services: [custom], exclusions: ['gosuslugi.ru'] } });
    await store.update({ enabled: false, lastStrategy: 'tls-hostfake' });
    const data = await saved(target);
    expect(data).toMatchObject({ version: 5, enabled: false, lastStrategy: 'tls-hostfake' });
    expect(data.settings).toMatchObject({ services: [custom], exclusions: ['gosuslugi.ru'] });
    // A fresh store sees the same thing.
    expect((await new PreferencesStore(target).read()).settings.exclusions).toEqual(['gosuslugi.ru']);
  });

  it('serialises concurrent updates without losing any', async () => {
    const target = await file();
    const store = new PreferencesStore(target);
    await Promise.all([
      store.update({ lastStrategy: 'a' }),
      store.update({ settings: { ...defaultSettings(), exclusions: ['x.com'] } }),
      store.update({ enabled: false }),
    ]);
    expect(await saved(target)).toMatchObject({
      lastStrategy: 'a',
      enabled: false,
      settings: { exclusions: ['x.com'] },
    });
  });

  it('returns copies, not the internal state', async () => {
    const store = new PreferencesStore(await file());
    (await store.read()).settings.exclusions.push('mutated.com');
    expect((await store.read()).settings.exclusions).toEqual([]);
  });
});

describe('PreferencesStore damaged or unreadable file', () => {
  it('moves invalid JSON aside before using defaults', async () => {
    const target = await file('{not json');
    const store = new PreferencesStore(target, { now: () => 123 });
    expect((await store.read()).settings).toEqual(defaultSettings());
    expect(await readFile(path.join(path.dirname(target), 'preferences.corrupt-123.json'), 'utf8')).toBe('{not json');
    await store.update({ enabled: false });
    expect((await saved(target)).enabled).toBe(false);
  });

  it('retries a transient read error and then loads the real settings', async () => {
    const target = await file(JSON.stringify({ enabled: false, lastStrategy: 'tls-split' }));
    let calls = 0;
    const store = new PreferencesStore(target, {
      readRetryDelaysMs: [1, 1, 1],
      readText: async (name) => {
        if (calls++ < 2) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        return readFile(name, 'utf8');
      },
    });
    expect(await store.read()).toMatchObject({ enabled: false, lastStrategy: 'tls-split' });
    expect(calls).toBe(3);
  });

  it('never overwrites a file that stays unreadable', async () => {
    const original = JSON.stringify({ enabled: false, lastStrategy: 'keep-me' });
    const target = await file(original);
    const store = new PreferencesStore(target, {
      readRetryDelaysMs: [1, 1],
      readText: async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
    });
    expect((await store.read()).lastStrategy).toBeNull();
    await expect(store.update({ enabled: true })).rejects.toThrow();
    expect(await readFile(target, 'utf8')).toBe(original);
  });

  it('refuses to write through a symlinked directory', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'prefs link '));
    dirs.push(dir);
    const real = path.join(dir, 'real');
    await mkdir(real);
    await symlink(real, path.join(dir, 'link'), 'junction');
    const store = new PreferencesStore(path.join(dir, 'link', 'preferences.json'));
    await expect(store.update({ enabled: false })).rejects.toThrow();
    expect(await readdir(real)).toEqual([]);
  });
});
