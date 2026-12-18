import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Installation } from '../shared/contracts';

/** Inspect only the bundled resources directory, never external installations. */
export async function inspectBundledInstallation(resourcesDirectory: string): Promise<Installation> {
  const root = path.resolve(resourcesDirectory, 'zapret2');
  const executable = path.join(root, 'winws2.exe');
  let winws2Path: string | null = null;
  try {
    if ((await stat(executable)).isFile()) winws2Path = executable;
  } catch {
    /* reported by diagnostics */
  }
  let luaFiles: string[] = [];
  try {
    const directory = path.join(root, 'lua');
    const entries = await readdir(directory, { withFileTypes: true });
    luaFiles = entries
      .filter((entry) => entry.isFile() && /\.lua(?:\.gz)?$/i.test(entry.name))
      .map((entry) => path.join(directory, entry.name))
      .sort();
  } catch {
    /* reported by diagnostics */
  }
  return { root, winws2Path, luaFiles, source: 'bundled' };
}

export function buildLuaInitArgs(installation: Installation): string[] {
  const files = new Map<string, string>();
  for (const file of installation.luaFiles) {
    if (!path.isAbsolute(file)) continue;
    const name = path.basename(file).toLowerCase();
    const key = name.replace(/\.gz$/, '');
    if (!files.has(key) || name === key) files.set(key, file);
  }
  return ['zapret-lib.lua', 'zapret-antidpi.lua']
    .map((name) => files.get(name))
    .filter((file): file is string => Boolean(file))
    .map((file) => `--lua-init=@${file}`);
}
