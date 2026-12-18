import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Installation } from '../shared/contracts';
import { runDiagnostics } from './index';
import { inspectBundledInstallation } from '../engine/index';

vi.mock('./windows', () => ({
  inspectWindows: async () => [{ id: 'windows-bfe', label: 'Служба BFE', state: 'ok', message: 'BFE работает' }],
}));
const tempRoots: string[] = [];
afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('startup diagnostics', () => {
  it('distinguishes an undiscovered installation from readiness', async () => {
    const report = await runDiagnostics({ root: null, winws2Path: null, luaFiles: [], source: 'bundled' });
    expect(report.status).toBe('not-found');
    expect(report.checks.find((check) => check.id === 'network')?.status).toBe('skipped');
  });

  it('validates files, reports missing Lua and succeeds after a retry', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'zapret-diagnostics-'));
    tempRoots.push(root);
    const bin = root;
    const exe = path.join(bin, 'winws2.exe');
    const lua = path.join(root, 'zapret-lib.lua');
    const antidpi = path.join(root, 'zapret-antidpi.lua');
    await writeFile(exe, 'test');
    await Promise.all(
      ['WinDivert64.sys', 'WinDivert.dll', 'cygwin1.dll'].map((name) => writeFile(path.join(bin, name), 'test')),
    );
    const extraLua = ['zapret-auto.lua', 'zapret-obfs.lua', 'zapret-tests.lua', 'zapret-pcap.lua'].map((name) =>
      path.join(root, name),
    );
    await Promise.all(extraLua.map((file) => writeFile(file, 'test')));
    await writeFile(antidpi, 'test');
    const installation: Installation = {
      root,
      winws2Path: exe,
      luaFiles: [lua, antidpi, ...extraLua],
      source: 'bundled',
    };
    expect((await runDiagnostics(installation)).status).toBe('failed');
    await writeFile(lua, 'test');
    const report = await runDiagnostics(installation);
    expect(report.status).toBe('ready');
    await rm(path.join(root, 'WinDivert.dll'));
    await rm(path.join(root, 'WinDivert64.sys'));
    const broken = await runDiagnostics(installation);
    expect(broken.status).toBe('failed');
    expect(broken.checks.find((check) => check.id === 'dependency-WinDivert.dll')?.status).toBe('failed');
    expect(broken.checks.find((check) => check.id === 'dependency-WinDivert64.sys')?.status).toBe('failed');
    expect(report.checks.find((check) => check.id === 'network')?.status).toBe('skipped');
    expect(Number.isNaN(Date.parse(report.checkedAt))).toBe(false);
  });

  it('requires both core Lua libraries and explains bundle recovery', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'zapret-diagnostics-'));
    tempRoots.push(root);
    const exe = path.join(root, 'winws2.exe');
    const library = path.join(root, 'zapret-lib.lua');
    await writeFile(exe, 'test');
    await writeFile(library, 'test');
    const report = await runDiagnostics({ root, winws2Path: exe, luaFiles: [library], source: 'bundled' });
    const missing = report.checks.find((check) => check.id === 'lua-required-zapret-antidpi.lua');
    expect(report.status).toBe('failed');
    expect(missing?.message).toContain('переустановите приложение');
    expect(report.checks.map((check) => check.message).join(' ')).not.toMatch(/выбер|скача|настро/i);
  });

  it('prepares ordered Lua arguments through bundled inspection and rejects missing files', async () => {
    const resources = await mkdtemp(path.join(os.tmpdir(), 'ресурсы с пробелами '));
    tempRoots.push(resources);
    const root = path.join(resources, 'zapret2'),
      luaDir = path.join(root, 'lua');
    await mkdir(luaDir, { recursive: true });
    await Promise.all(
      ['winws2.exe', 'cygwin1.dll', 'WinDivert.dll', 'WinDivert64.sys'].map((name) =>
        writeFile(path.join(root, name), 'fixture'),
      ),
    );
    const names = [
      'zapret-lib.lua',
      'zapret-antidpi.lua',
      'zapret-auto.lua',
      'zapret-obfs.lua',
      'zapret-tests.lua',
      'zapret-pcap.lua',
    ];
    await Promise.all(names.map((name) => writeFile(path.join(luaDir, name), 'fixture')));
    const report = await runDiagnostics(await inspectBundledInstallation(resources));
    expect(report.luaInitArgs).toEqual([
      `--lua-init=@${path.join(luaDir, names[0])}`,
      `--lua-init=@${path.join(luaDir, names[1])}`,
    ]);
    expect(report.checks.find((check) => check.id === 'lua-init')?.status).toBe('passed');
    await rm(path.join(luaDir, 'zapret-antidpi.lua'));
    const broken = await runDiagnostics(await inspectBundledInstallation(resources));
    expect(broken.luaInitArgs).toEqual([]);
    expect(broken.checks.find((check) => check.id === 'lua-init')?.status).toBe('failed');
  });
  it('detects an empty embedded executable', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'zapret-diagnostics-'));
    tempRoots.push(root);
    const exe = path.join(root, 'winws2.exe');
    await writeFile(exe, '');
    const report = await runDiagnostics({ root, winws2Path: exe, luaFiles: [], source: 'bundled' });
    expect(report.checks.find((check) => check.id === 'winws2')?.message).toContain('пуст');
    expect(report.status).toBe('failed');
  });
});
