import { execFile } from 'node:child_process';
import path from 'node:path';

export type WindowsState = 'ok' | 'warning' | 'unknown' | 'skipped';
export interface WindowsCheck {
  id: string;
  label: string;
  state: WindowsState;
  message: string;
}
type Command = (file: string, args: string[]) => Promise<string>;

const runCommand: Command = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 2500, windowsHide: true, maxBuffer: 256 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });

/** Read-only system checks. The command adapter is injectable for offline testing. */
export async function inspectWindows(
  platform = process.platform,
  command: Command = runCommand,
): Promise<WindowsCheck[]> {
  if (platform !== 'win32')
    return [
      {
        id: 'windows-bfe',
        label: 'Служба BFE',
        state: 'skipped',
        message: 'Проверка служб доступна только в Windows.',
      },
    ];
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot)
    return [
      {
        id: 'windows-bfe',
        label: 'Служба BFE',
        state: 'unknown',
        message: 'Не удалось определить системную папку Windows.',
      },
    ];
  const sc = path.win32.join(systemRoot, 'System32', 'sc.exe');
  const bfe = await inspectBfe(sc, command);
  const proxy = await inspectProxy(path.win32.join(systemRoot, 'System32', 'reg.exe'), command);
  return [bfe, proxy];
}

async function inspectBfe(sc: string, command: Command): Promise<WindowsCheck> {
  try {
    const output = await command(sc, ['query', 'BFE']);
    // The numeric service state is stable across Windows UI languages.
    const match = output.match(/\bSTATE\s*:\s*(\d+)\b/i);
    if (!match)
      return {
        id: 'windows-bfe',
        label: 'Служба BFE',
        state: 'unknown',
        message: 'Не удалось определить состояние службы BFE.',
      };
    return match[1] === '4'
      ? { id: 'windows-bfe', label: 'Служба BFE', state: 'ok', message: 'Служба BFE запущена.' }
      : {
          id: 'windows-bfe',
          label: 'Служба BFE',
          state: 'warning',
          message: 'Служба BFE не запущена. Это может помешать работе сетевой фильтрации.',
        };
  } catch {
    return {
      id: 'windows-bfe',
      label: 'Служба BFE',
      state: 'unknown',
      message: 'Не удалось прочитать состояние BFE. Повторите проверку.',
    };
  }
}

async function inspectProxy(reg: string, command: Command): Promise<WindowsCheck> {
  const base = { id: 'windows-proxy', label: 'Системный прокси' };
  try {
    const output = await command(reg, [
      'query',
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      '/v',
      'ProxyEnable',
    ]);
    const match = output.match(/\bProxyEnable\s+REG_DWORD\s+0x([\da-f]+)/i);
    if (!match) return { ...base, state: 'unknown', message: 'Не удалось определить состояние системного прокси.' };
    return parseInt(match[1], 16) === 0
      ? { ...base, state: 'ok', message: 'Системный прокси не включён.' }
      : { ...base, state: 'warning', message: 'Системный прокси включён. Он может влиять на соединение.' };
  } catch {
    return { ...base, state: 'unknown', message: 'Нет данных о системном прокси. Повторите проверку.' };
  }
}
