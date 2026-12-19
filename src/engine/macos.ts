import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { InspectionReport } from '../shared/contracts';
import type { Strategy } from './strategies';

export const MAC_PROXY_PORT = 19876;

export function macStrategies(): Strategy[] {
  return [
    { id: 'mac-tlsrec-midsld', name: 'TLS · середина домена', args: ['--tlsrec=midsld'] },
    ...[1, 3, 5].map((offset) => ({
      id: `mac-tlsrec-${offset}`,
      name: `TLS · начало имени +${offset}`,
      args: [`--tlsrec=host+${offset}`],
    })),
  ];
}

export async function inspectMac(resourcesDirectory: string): Promise<InspectionReport> {
  const root = path.resolve(resourcesDirectory, 'macos');
  const executable = path.join(root, 'tpws');
  let valid: boolean;
  try {
    const info = await lstat(executable);
    const canonicalRoot = await realpath(root);
    const canonicalExe = await realpath(executable);
    valid = info.isFile() && !(await lstat(root)).isSymbolicLink() && path.dirname(canonicalExe) === canonicalRoot;
    if (valid) await access(canonicalExe, constants.X_OK);
  } catch {
    valid = false;
  }
  const check = {
    id: 'tpws',
    label: 'Движок tpws для macOS',
    status: valid ? ('passed' as const) : ('failed' as const),
    message: valid ? 'Исполняемый файл найден.' : 'Не найден допустимый исполняемый файл macos/tpws.',
    path: executable,
  };
  return {
    installation: { root, macProxyPort: MAC_PROXY_PORT, winws2Path: null, luaFiles: [], source: 'bundled' },
    checks: [check],
    status: valid ? 'ready' : 'failed',
    luaInitArgs: [],
    checkedAt: new Date().toISOString(),
  };
}
