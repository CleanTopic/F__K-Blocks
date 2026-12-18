import { execFile as defaultExecFile } from 'node:child_process';
import path from 'node:path';

type ExecFile = typeof defaultExecFile;

/**
 * A token is elevated when it runs at High (S-1-16-12288) or System (S-1-16-16384) integrity.
 * Unlike the Administrators group SID, which is also present (deny-only) in a filtered
 * token of an admin user, the integrity level is locale-independent and reflects the real UAC state.
 */
export function isElevatedGroupsOutput(output: string): boolean {
  return /\bS-1-16-(?:12288|16384)\b/.test(output);
}

let cached: Promise<boolean> | undefined;

/** Reports whether this process is elevated. Windows only; resolves false elsewhere or on any failure. */
export function isProcessElevated(
  platform: NodeJS.Platform = process.platform,
  execFile: ExecFile = defaultExecFile,
): Promise<boolean> {
  if (platform !== 'win32') return Promise.resolve(false);
  if (execFile === defaultExecFile && cached) return cached;
  const result = new Promise<boolean>((resolve) => {
    try {
      // Fixed built-in command, no shell and no user-controlled arguments.
      const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
      execFile(
        path.win32.join(root, 'System32', 'whoami.exe'),
        ['/groups', '/fo', 'csv', '/nh'],
        { windowsHide: true, encoding: 'utf8', timeout: 10_000 },
        (error, stdout) => {
          resolve(!error && isElevatedGroupsOutput(String(stdout)));
        },
      );
    } catch {
      resolve(false);
    }
  });
  if (execFile === defaultExecFile) cached = result;
  return result;
}
