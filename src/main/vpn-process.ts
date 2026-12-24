import { spawn as defaultSpawn, type ChildProcess } from 'node:child_process';
import { access, realpath } from 'node:fs/promises';
import path from 'node:path';
import { redactSecrets } from '../vpn/redact';
import { LogBuffer } from './log-buffer';
import { exited, waitForExit, forgetPid, reapOrphanImage, recordPid } from './orphan-process';
import { taskkill } from './windows-paths';

/** What to run: the file name inside the engine directory, its arguments and how to see that it is up. */
export interface VpnEngineSpec {
  macKillSwitch?: { host: string; port: number };
  /** File name only (no directory part), e.g. "sing-box.exe". */
  executable: string;
  args: string[];
  /**
   * The engine counts as started when one of its output lines matches. If nothing matches within the ready timeout
   * but the process is still alive it counts as started too (an engine that fails to set up the tunnel exits).
   * Without a pattern it counts as started once it has spawned.
   */
  readyPattern?: RegExp;
  /** Only lines matching this are kept in the log (privacy: connection lines carry destinations). */
  keepPattern?: RegExp;
  /** Literal secrets removed from every kept line. */
  secrets?: readonly string[];
}

export interface VpnEngineProcess {
  start(spec: VpnEngineSpec, signal: AbortSignal): Promise<void>;
  /** Runs the engine once to completion (e.g. `sing-box check`); resolves with its exit code and redacted output. */
  runOnce(spec: Pick<VpnEngineSpec, 'executable' | 'args' | 'secrets'>, timeoutMs: number): Promise<RunOnceResult>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  isRunning(): boolean;
  /** Synchronous last resort for a hung shutdown: kills the child (and its tree on Windows) without waiting. */
  killNow?(): void;
  onExit(listener: (code: number | null) => void): () => void;
  getLog(): string[];
  onLog(listener: (line: string) => void): () => void;
}

export interface RunOnceResult {
  code: number | null;
  output: string[];
}

export interface VpnEngineOptions {
  /** Resolves false when the app lacks administrator rights (TUN / tunnel services need them). */
  ensureElevated?: () => Promise<boolean>;
  /**
   * Called with the realpath'd engine directory and file name right before every spawn; it must throw when the files
   * do not match their pinned SHA-256 (see integrity.ts).
   */
  verify?: (directory: string, executable: string) => Promise<void>;
  /**
   * Pid file of the running engine. After a crash of the app the engine outlives it and keeps the tunnel up; the next
   * start ends it first, but only when that pid still runs exactly this executable.
   */
  pidFile?: string;
  reapOrphan?: (pidFile: string, image: string) => Promise<boolean>;
  /** Force-kills a pid and its children; injectable for tests (default: taskkill on Windows). */
  forceKill?: (pid: number) => Promise<void>;
  readyTimeoutMs?: number;
  stopTimeoutMs?: number;
  logLines?: number;
}

export const VPN_NOT_ELEVATED_MESSAGE =
  'Для VPN нужны права администратора. Запустите F__K Blocks от имени администратора.';

type SpawnFn = typeof defaultSpawn;

const forceKillTree = (pid: number): Promise<void> => taskkill(pid, { tree: true, timeout: 5000 });

const stopped = (): Error => new Error('Запуск VPN отменён.');

/**
 * Owns exactly one VPN engine child (never searches for or kills other processes). The executable must be a plain
 * file name that resolves, after realpath, to a file directly inside the engine directory; it runs with
 * `shell: false` and a minimal environment.
 */
export function createVpnEngineProcess(
  root: string,
  options: VpnEngineOptions = {},
  spawnProcess: SpawnFn = defaultSpawn,
): VpnEngineProcess {
  if (!path.isAbsolute(root)) throw new Error('Путь к движку VPN должен быть абсолютным.');
  const engineRoot = path.resolve(root);
  const readyTimeout = options.readyTimeoutMs ?? 8_000;
  const stopTimeout = options.stopTimeoutMs ?? 5_000;
  const log = new LogBuffer({ maxLines: options.logLines ?? 200 });
  const exits = new Set<(code: number | null) => void>();
  let child: ChildProcess | null = null;
  let disposed = false;
  let starting = false;
  let stopping: Promise<void> | null = null;

  async function resolveExecutable(name: string): Promise<{ exe: string; cwd: string }> {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error('Недопустимое имя файла движка.');
    const cwd = await realpath(engineRoot).catch(() => {
      throw new Error('Движок VPN не установлен.');
    });
    const exe = await realpath(path.join(engineRoot, name)).catch(() => {
      throw new Error('Движок VPN не установлен.');
    });
    if (path.dirname(exe) !== cwd) throw new Error('Исполняемый файл движка находится вне комплекта.');
    await access(exe).catch(() => {
      throw new Error('Нет доступа к файлу движка VPN.');
    });
    await options.verify?.(cwd, name);
    return { exe, cwd };
  }

  const childEnv = (): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['SystemRoot', 'windir', 'TEMP', 'TMP', 'PATH']) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    return env;
  };

  function stop(): Promise<void> {
    if (stopping) return stopping;
    const current = child;
    if (!current) return Promise.resolve();
    stopping = (async () => {
      if (!exited(current)) {
        current.kill();
        if (!(await waitForExit(current, stopTimeout))) {
          current.kill('SIGKILL');
          const force = options.forceKill ?? (process.platform === 'win32' ? forceKillTree : undefined);
          if (!exited(current) && current.pid && force) await force(current.pid).catch(() => undefined);
          if (!(await waitForExit(current, Math.min(3000, stopTimeout))))
            throw new Error('Не удалось остановить движок VPN. Повторите отключение.');
        }
      }
      if (child === current) child = null;
    })().finally(() => {
      stopping = null;
    });
    return stopping;
  }

  const keep = (spec: Pick<VpnEngineSpec, 'keepPattern' | 'secrets'>, line: string): string | null => {
    if (spec.keepPattern && !spec.keepPattern.test(line)) return null;
    return redactSecrets(line, spec.secrets ?? []);
  };

  return {
    async start(spec, signal) {
      if (disposed) throw new Error('Управление VPN уже завершено.');
      if (signal.aborted) throw stopped();
      if (child || starting) throw new Error('VPN уже запущен или запускается.');
      starting = true;
      try {
        const { exe, cwd } = await resolveExecutable(spec.executable);
        if (options.ensureElevated && !(await options.ensureElevated())) throw new Error(VPN_NOT_ELEVATED_MESSAGE);
        if (signal.aborted || disposed) throw stopped();
        if (options.pidFile) await (options.reapOrphan ?? reapOrphanImage)(options.pidFile, exe);
        if (signal.aborted || disposed) throw stopped();
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          let timer: NodeJS.Timeout | undefined;
          const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            if (error) reject(error);
            else resolve();
          };
          const abort = () => void stop().then(() => finish(stopped()), finish);
          signal.addEventListener('abort', abort, { once: true });
          try {
            const proc = spawnProcess(exe, spec.args, {
              cwd,
              shell: false,
              windowsHide: true,
              stdio: ['ignore', 'pipe', 'pipe'],
              env: childEnv(),
            });
            child = proc;
            if (options.pidFile) void recordPid(options.pidFile, proc.pid).catch(() => undefined);
            const onData = (source: string) => (chunk: Buffer | string) => {
              const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
              for (const raw of text.split(/\r\n|\n|\r/)) {
                if (!raw) continue;
                if (spec.readyPattern?.test(raw) && !settled) finish();
                const kept = keep(spec, raw);
                if (kept !== null) log.write(source, `${kept}\n`);
              }
            };
            proc.stdout?.on('data', onData('stdout'));
            proc.stderr?.on('data', onData('stderr'));
            log.note('--- запуск VPN ---');
            let spawned = false;
            proc.on('error', () => {
              if (spawned) return log.note('Ошибка управления процессом VPN.');
              if (child === proc) child = null;
              finish(new Error('Не удалось запустить движок VPN.'));
            });
            proc.once('spawn', () => {
              spawned = true;
              if (signal.aborted) return abort();
              if (spec.readyPattern) {
                timer = setTimeout(() => {
                  if (child === proc && proc.exitCode === null && proc.signalCode === null) finish();
                  else finish(new Error('Движок VPN не подтвердил запуск вовремя.'));
                }, readyTimeout);
              } else finish();
            });
            proc.once('exit', (code) => {
              if (child === proc) child = null;
              if (options.pidFile) void forgetPid(options.pidFile).catch(() => undefined);
              log.flush();
              log.note(`--- VPN остановлен, код ${code === null ? 'нет' : code} ---`);
              for (const listener of exits) {
                try {
                  listener(code);
                } catch {
                  /* listener errors must not affect process cleanup */
                }
              }
              if (!settled)
                finish(signal.aborted ? stopped() : new Error('Движок VPN завершился до подтверждения запуска.'));
            });
          } catch {
            finish(new Error('Не удалось создать процесс движка VPN.'));
          }
        });
      } finally {
        starting = false;
      }
    },

    async runOnce(spec, timeoutMs) {
      const { exe, cwd } = await resolveExecutable(spec.executable);
      return new Promise<RunOnceResult>((resolve, reject) => {
        const output: string[] = [];
        let proc: ChildProcess;
        try {
          proc = spawnProcess(exe, spec.args, {
            cwd,
            shell: false,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: childEnv(),
          });
        } catch {
          return reject(new Error('Не удалось запустить проверку конфигурации VPN.'));
        }
        const collect = (chunk: Buffer | string) => {
          for (const line of (typeof chunk === 'string' ? chunk : chunk.toString('utf8')).split(/\r\n|\n|\r/)) {
            if (line.trim() && output.length < 20)
              output.push(redactSecrets(line.trim(), spec.secrets ?? []).slice(0, 500));
          }
        };
        proc.stdout?.on('data', collect);
        proc.stderr?.on('data', collect);
        const timer = setTimeout(() => {
          proc.kill();
          reject(new Error('Проверка конфигурации VPN не завершилась вовремя.'));
        }, timeoutMs);
        proc.once('error', () => {
          clearTimeout(timer);
          reject(new Error('Не удалось запустить проверку конфигурации VPN.'));
        });
        proc.once('exit', (code) => {
          clearTimeout(timer);
          resolve({ code, output });
        });
      });
    },

    stop,
    async dispose() {
      disposed = true;
      await stop();
      exits.clear();
    },
    killNow() {
      const current = child;
      if (!current || current.exitCode !== null || current.signalCode !== null) return;
      try {
        current.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      const force = options.forceKill ?? (process.platform === 'win32' ? forceKillTree : undefined);
      if (current.pid && force) void force(current.pid).catch(() => undefined);
    },
    isRunning() {
      return child !== null && child.exitCode === null && child.signalCode === null;
    },
    onExit(listener) {
      exits.add(listener);
      return () => exits.delete(listener);
    },
    getLog() {
      return log.snapshot();
    },
    onLog(listener) {
      return log.onLine(listener);
    },
  };
}
