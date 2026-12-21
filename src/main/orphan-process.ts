import { execFile } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Command line of a running process, or null when there is no such process. */
export type CommandOf = (pid: number) => Promise<string | null>;

export function psCommand(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('ps', ['-p', String(pid), '-o', 'command='], { timeout: 3000 }, (error, stdout) => {
      const text = String(stdout).trim();
      resolve(error || !text ? null : text);
    });
  });
}

/** True only for the exact helper this app starts: tpws in SOCKS mode bound to our port. */
export function isOurTpws(command: string, port: number): boolean {
  const [executable, ...args] = command.split(/\s+--/);
  return path.posix.basename(executable) === 'tpws' && args.includes('socks') && args.includes(`port=${port}`);
}

export async function recordPid(pidFile: string, pid: number | undefined): Promise<void> {
  if (pid) await writeFile(pidFile, `${pid}\n`, { mode: 0o600 });
}

export async function forgetPid(pidFile: string): Promise<void> {
  await rm(pidFile, { force: true });
}

/**
 * After a crash or SIGKILL of the app its tpws can stay on the local port. The previous run's pid file names
 * it; it is ended only when the pid still runs our tpws on this port (a reused pid is left alone).
 * Returns true when an orphan was ended.
 */
export async function reapOrphan(
  pidFile: string,
  port: number,
  commandOf: CommandOf = psCommand,
  kill: (pid: number, signal: NodeJS.Signals | 0) => void = process.kill.bind(process),
): Promise<boolean> {
  let pid: number;
  try {
    pid = Number((await readFile(pidFile, 'utf8')).trim());
  } catch {
    return false;
  }
  await forgetPid(pidFile);
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
  const command = await commandOf(pid);
  if (!command || !isOurTpws(command, port)) return false;
  try {
    kill(pid, 'SIGTERM');
    // Keep the two-second grace period, but spawn fewer ps processes and never escalate on a changed command.
    for (const delay of [50, 100, 150, 300, 400, 500, 500]) {
      await sleep(delay);
      if ((await commandOf(pid)) !== command) return true;
    }
    kill(pid, 'SIGKILL');
    await sleep(200);
  } catch {
    /* already gone or not ours to signal */
  }
  return true;
}

/** Full image path of a running process, or null when there is no such process (Windows). */
export type ImageOf = (pid: number) => Promise<string | null>;

/**
 * Without the UTF-8 output encoding PowerShell prints a path in the OEM code page, so an install folder with
 * Cyrillic letters never matched the expected image and its orphaned engine was never ended.
 */
export const IMAGE_OF_SCRIPT =
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
  '$p = Get-Process -Id ([int]$env:FKB_ORPHAN_PID) -ErrorAction SilentlyContinue; if ($p) { $p.Path }';

/**
 * The pid goes through the environment, never into the script text, so nothing can be injected into the command.
 */
export function windowsImageOf(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    execFile(
      path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', IMAGE_OF_SCRIPT],
      {
        timeout: 10_000,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, FKB_ORPHAN_PID: String(pid) },
      },
      (error, stdout) => {
        const text = String(stdout).trim();
        resolve(error || !text ? null : text);
      },
    );
  });
}

/** `taskkill /PID <pid> /F` with fixed arguments and no shell. */
export function windowsKill(pid: number): Promise<void> {
  return new Promise((resolve) => {
    const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    execFile(
      path.join(root, 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/F'],
      { windowsHide: true, timeout: 10_000 },
      () => resolve(),
    );
  });
}

const sameImage = (a: string, b: string): boolean =>
  path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();

/**
 * After a crash of the app its winws2.exe keeps running and holds the WinDivert handle; a second instance would
 * then fight it for the same traffic. The previous run's pid file names it; it is ended only when that pid still
 * runs exactly our winws2.exe (a reused pid belonging to another program is left alone).
 * Returns true when an orphan was ended.
 */
export async function reapOrphanImage(
  pidFile: string,
  expectedImage: string,
  imageOf: ImageOf = windowsImageOf,
  kill: (pid: number) => Promise<void> = windowsKill,
): Promise<boolean> {
  let pid: number;
  try {
    pid = Number((await readFile(pidFile, 'utf8')).trim());
  } catch {
    return false;
  }
  await forgetPid(pidFile);
  if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) return false;
  const image = await imageOf(pid);
  if (!image || !sameImage(image, expectedImage)) return false;
  await kill(pid);
  for (let i = 0; i < 20; i++) {
    if (!(await imageOf(pid))) return true;
    await sleep(100);
  }
  return true;
}
