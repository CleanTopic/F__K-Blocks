import { execFile } from 'node:child_process';
import path from 'node:path';

/** The Windows directory; `SystemRoot` is always set on a real system, the fallbacks cover a stripped environment. */
export const systemRoot = (): string => process.env.SystemRoot || process.env.windir || 'C:\\Windows';

export const system32 = (...parts: string[]): string => path.join(systemRoot(), 'System32', ...parts);

export const powerShellExe = (): string => system32('WindowsPowerShell', 'v1.0', 'powershell.exe');

/** `taskkill /PID <pid> /F` (with `/T` for the whole tree): fixed arguments, no shell. Never rejects. */
export function taskkill(pid: number, { tree = false, timeout = 10_000 } = {}): Promise<void> {
  return new Promise((resolve) => {
    execFile(
      system32('taskkill.exe'),
      ['/PID', String(pid), ...(tree ? ['/T'] : []), '/F'],
      { windowsHide: true, timeout },
      () => resolve(),
    );
  });
}
