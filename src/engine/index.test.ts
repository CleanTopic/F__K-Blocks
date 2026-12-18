import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildLuaInitArgs, inspectBundledInstallation } from './index';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
describe('bundled installation', () => {
  it('uses only resources/zapret2 and absolute Lua paths with Cyrillic and spaces', async () => {
    const resources = await mkdtemp(path.join(os.tmpdir(), 'ресурсы с пробелами '));
    roots.push(resources);
    const root = path.join(resources, 'zapret2');
    await mkdir(path.join(root, 'lua'), { recursive: true });
    await writeFile(path.join(root, 'winws2.exe'), 'fixture');
    await writeFile(path.join(root, 'lua', 'zapret-lib.lua'), 'fixture');
    await writeFile(path.join(root, 'lua', 'zapret-antidpi.lua'), 'fixture');
    const result = await inspectBundledInstallation(resources);
    expect(result.root).toBe(root);
    expect(result.winws2Path).toBe(path.join(root, 'winws2.exe'));
    expect(buildLuaInitArgs(result)).toEqual([
      `--lua-init=@${path.join(root, 'lua', 'zapret-lib.lua')}`,
      `--lua-init=@${path.join(root, 'lua', 'zapret-antidpi.lua')}`,
    ]);
  });
  it('resolves relocated resources independently of the current directory', async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), 'переезд комплект '));
    roots.push(parent);
    const original = path.join(parent, 'старое место'),
      moved = path.join(parent, 'новое место');
    await mkdir(path.join(original, 'zapret2', 'lua'), { recursive: true });
    await writeFile(path.join(original, 'zapret2', 'winws2.exe'), 'fixture');
    await writeFile(path.join(original, 'zapret2', 'lua', 'zapret-lib.lua'), 'fixture');
    await writeFile(path.join(original, 'zapret2', 'lua', 'zapret-antidpi.lua'), 'fixture');
    await rename(original, moved);
    const result = await inspectBundledInstallation(moved);
    expect(result.winws2Path).toBe(path.join(moved, 'zapret2', 'winws2.exe'));
    expect(buildLuaInitArgs(result)).toEqual([
      `--lua-init=@${path.join(moved, 'zapret2', 'lua', 'zapret-lib.lua')}`,
      `--lua-init=@${path.join(moved, 'zapret2', 'lua', 'zapret-antidpi.lua')}`,
    ]);
  });
  it('does not fall back to a neighboring installation when bundled files are missing', async () => {
    const resources = await mkdtemp(path.join(os.tmpdir(), 'resources '));
    roots.push(resources);
    await writeFile(path.join(resources, 'winws2.exe'), 'unrelated');
    const result = await inspectBundledInstallation(resources);
    expect(result.root).toBe(path.join(resources, 'zapret2'));
    expect(result.winws2Path).toBeNull();
    expect(result.luaFiles).toEqual([]);
  });
});
