import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { scanMacApps, installedAppCatalog, parseInstalledApps } from './installed-apps';

const app = { name: 'Браузер', path: 'C:\\Apps\\Browser.exe', icon: null };

describe('installed programs', () => {
  it('discovers bundles in subfolders without exposing nested helpers or incomplete apps', async () => {
    const root = await mkdtemp(join(tmpdir(), 'mac-apps-'));
    try {
      const path = join(root, 'Tools', 'Demo.app');
      for (const bundle of [path, join(path, 'Helper.app')]) {
        await mkdir(join(bundle, 'Contents'), { recursive: true });
        await writeFile(join(bundle, 'Contents', 'Info.plist'), '');
      }
      await mkdir(join(root, 'Empty.app'));
      expect(await scanMacApps([root])).toEqual([{ path, name: 'Demo', icon: null }]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('keeps normalized local executables, prefers the first shortcut name and drops supplied icons', () => {
    const rows = [
      { name: app.name, path: 'c:/Apps/Browser.exe', icon: 'https://example.test' },
      { name: 'other', path: app.path.toLowerCase() },
      { name: 'share', path: '\\\\server\\app.exe' },
      { name: 'arguments', path: app.path + ' --run' },
      { name: 'relative', path: 'app.exe' },
      { name: 'script', path: 'C:\\Apps\\app.cmd' },
      { name: '', path: 'C:\\Apps\\missing.exe' },
      null,
    ];
    expect(parseInstalledApps(JSON.stringify(rows))).toEqual([app]);
  });

  it('keeps the Store display name and only the resolved executable, not the package ID or traversal', () => {
    const root = 'C:/Program Files/WindowsApps/OpenAI.Codex_1.0.0.0_x64__example';
    const path = root + '/app/ChatGPT.exe';
    const rows = [
      { name: 'ChatGPT', path },
      { name: 'Other entry', path: path.toLowerCase() },
      { name: 'Alias', path: 'OpenAI.Codex_example!App' },
      { name: 'Outside', path: root + '/../other.exe' },
    ];
    expect(parseInstalledApps(JSON.stringify(rows))).toEqual([
      { name: 'ChatGPT', path: path.replaceAll('/', '\\'), icon: null },
    ]);
  });

  it('caps the number of results and label lengths', () => {
    const rows = Array.from({ length: 2010 }, (_, i) => ({ name: 'a'.repeat(250), path: 'C:/Apps/' + i + '.exe' }));
    const apps = parseInstalledApps(JSON.stringify(rows));
    expect(apps).toHaveLength(2000);
    expect(apps[0].name).toHaveLength(128);
  });

  it('shares in-flight discovery and only permits exact matches in the latest list', async () => {
    const scan = vi
      .fn()
      .mockResolvedValueOnce([app])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('timeout'));
    const catalog = installedAppCatalog(scan);
    expect(catalog.accepts(app.path)).toBe(false);
    await Promise.all([catalog.list(), catalog.list()]);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(catalog.accepts(app.path)).toBe(true);
    expect(catalog.accepts(app.path.toLowerCase())).toBe(false);
    expect(catalog.accepts([app.path])).toBe(false);
    expect(catalog.accepts(app.path + ' --run')).toBe(false);
    await catalog.list();
    expect(catalog.accepts(app.path)).toBe(false);
    await expect(catalog.list()).rejects.toThrow('timeout');
  });

  it('keeps the previous results and reports the error when a scan fails', async () => {
    const scan = vi.fn().mockResolvedValueOnce([app]).mockRejectedValueOnce(new Error('timeout'));
    const onError = vi.fn();
    const catalog = installedAppCatalog(scan, onError);
    await catalog.list();
    await expect(catalog.list()).rejects.toThrow('timeout');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(catalog.accepts(app.path)).toBe(true);
    expect(catalog.paths()).toEqual([app.path]);
    expect(catalog.cached()).toEqual([app]);
  });
});
