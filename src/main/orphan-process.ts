import { execFile } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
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
  const [executable = ''] = command.split(/\s+--/, 1);
  return /(^|\/)tpws(\s|$)/.test(executable) && command.includes(' --socks') && command.includes(` --port=${port}`);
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
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      if (!(await commandOf(pid))) return true;
    }
    kill(pid, 'SIGKILL');
    await sleep(200);
  } catch {
    /* already gone or not ours to signal */
  }
  return true;
}
