import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { InspectionReport } from '../shared/contracts';
import type { Strategy } from './strategies';

export const MAC_PROXY_PORT = 19876;

/**
 * Profiles of the bundled tpws, most robust first. A plain TLS record split (`--tlsrec`) alone does not pass the DPI
 * of several Russian providers: on those the ClientHello has to be cut across TCP segments and, usually, sent in the
 * reverse order (`--disorder`). The record-split profiles stay last for networks where the cheap ones are enough.
 */
export function macStrategies(): Strategy[] {
  return [
    {
      id: 'mac-split-midsld-disorder',
      name: 'Разрезать ClientHello · порядок наоборот',
      args: ['--split-pos=midsld', '--disorder'],
    },
    {
      id: 'mac-split-sld1-disorder',
      name: 'Разрезать после начала домена · наоборот',
      args: ['--split-pos=sld+1', '--disorder'],
    },
    {
      id: 'mac-split-sniext-disorder',
      name: 'Два разреза (SNI и домен) · наоборот',
      args: ['--split-pos=sniext+1,midsld', '--disorder'],
    },
    {
      id: 'mac-split-midsld-oob',
      name: 'Разрезать ClientHello · внеполосный байт',
      args: ['--split-pos=midsld', '--oob'],
    },
    {
      id: 'mac-tlsrec-split-disorder',
      name: 'Две TLS-записи и разрез · наоборот',
      args: ['--tlsrec=midsld', '--split-pos=midsld', '--disorder'],
    },
    {
      id: 'mac-tlsrec-sniext-split',
      name: 'TLS-запись по SNI и разрез',
      args: ['--tlsrec=sniext+1', '--split-pos=midsld'],
    },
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
