import { macKillSwitchRelease, macKillSwitchScript } from './mac-kill-switch';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, copyFile, mkdir, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { redactSecrets } from '../vpn/redact';
import { LogBuffer } from './log-buffer';
import type { RunOnceResult, VpnEngineProcess, VpnEngineSpec } from './vpn-process';

/**
 * Runs sing-box with root rights on macOS (a TUN device needs them) without leaving a root process nobody can stop.
 *
 * The app asks once for the administrator password (the system dialog of `osascript … with administrator
 * privileges`). A small `sh` supervisor then runs as root. It:
 *   1. copies sing-box and the config into a fresh root-only directory and re-checks the SHA-256 of the copy,
 *      so what runs as root is exactly the pinned file, whatever happens to the original afterwards;
 *   2. starts sing-box there and writes its own pid, the engine output and the exit code into files that the
 *      unprivileged app reads;
 *   3. ends sing-box (sing-box removes its routes itself on SIGTERM) when the stop file appears, when the app
 *      process disappears (crash, force quit) or when sing-box exits.
 * So disconnecting needs no second password and a crash of the app never leaves the tunnel up.
 */
function supervisorScript(guard?: VpnEngineSpec['macKillSwitch']) {
  return `
APPPID="$1"; STOP="$2"; LOG="$3"; PIDF="$4"; EXITF="$5"; SRC="$6"; SHA="$7"; CFG="$8"
set -u
umask 077
for f in "$STOP" "$LOG" "$PIDF" "$EXITF" "$SRC" "$CFG"; do
  case "$f" in /*) ;; *) exit 64 ;; esac
done
for f in "$LOG" "$PIDF" "$EXITF"; do
  if [ -L "$f" ]; then exit 65; fi
done
exec >> "$LOG" 2>&1
echo "fkb-supervisor: start uid=$(/usr/bin/id -u) pid=$$"
DIR="$(/usr/bin/mktemp -d /var/run/fkb-vpn.XXXXXXXX)" || { echo "fkb-supervisor: mktemp failed"; exit 70; }
FKB_OWNS_PF=no
finish() {
${guard ? macKillSwitchRelease : ''}
  /bin/rm -rf "$DIR"
}
echo "$$" > "$PIDF"
/bin/chmod 644 "$PIDF" 2>/dev/null
if ! /bin/cp "$SRC" "$DIR/sing-box" || ! /bin/cp "$CFG" "$DIR/config.json"; then
  echo "fkb-supervisor: copy failed"
  echo 72 > "$EXITF"; /bin/chmod 644 "$EXITF"; finish; exit 72
fi
GOT="$(/usr/bin/shasum -a 256 "$DIR/sing-box" | /usr/bin/cut -d ' ' -f 1)"
if [ "$GOT" != "$SHA" ]; then
  echo "ERROR integrity check failed"
  echo 73 > "$EXITF"; /bin/chmod 644 "$EXITF"; finish; exit 73
fi
/usr/bin/xattr -c "$DIR/sing-box" 2>/dev/null
/bin/chmod 700 "$DIR/sing-box"
cd "$DIR" || exit 74
${guard ? macKillSwitchScript(guard.host, guard.port) : ''}
"$DIR/sing-box" run -c "$DIR/config.json" --disable-color &
CHILD=$!
${guard ? 'fkb_allow_tun "$CHILD" || { /bin/kill -TERM "$CHILD"; wait "$CHILD"; finish; exit 74; }' : ''}
while /bin/kill -0 "$CHILD" 2>/dev/null && /bin/kill -0 "$APPPID" 2>/dev/null && [ ! -e "$STOP" ]; do
  /bin/sleep 1
done
if /bin/kill -0 "$CHILD" 2>/dev/null; then
  /bin/kill -TERM "$CHILD" 2>/dev/null
  i=0
  while /bin/kill -0 "$CHILD" 2>/dev/null && [ "$i" -lt 8 ]; do /bin/sleep 1; i=$((i+1)); done
  /bin/kill -KILL "$CHILD" 2>/dev/null
fi
wait "$CHILD" 2>/dev/null
echo "$?" > "$EXITF"
/bin/chmod 644 "$EXITF" 2>/dev/null
${guard ? `while /bin/kill -0 "$APPPID" 2>/dev/null && [ ! -e "$STOP" ]; do /bin/sleep 1; done` : ''}
finish
exit 0
`;
}
export const MAC_TUN_SCRIPT = supervisorScript();

export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The `do shell script` payload. It stays in the foreground on purpose: `do shell script … with administrator
 * privileges` does not let a background job outlive the call, so the osascript process lives as long as the VPN and
 * its end is the end of the supervisor.
 */
export function buildSupervisorCommand(args: readonly string[], guard?: VpnEngineSpec['macKillSwitch']): string {
  if (args.length !== 8 || args.some((arg) => arg.includes('\0') || arg.includes('\n')))
    throw new TypeError('Invalid supervisor arguments.');
  return `/bin/sh -c ${shellQuote(supervisorScript(guard))} fkb-vpn ${args.map(shellQuote).join(' ')}`;
}

export interface ElevatedRun {
  /** Settles when the command ends (for the supervisor: when the VPN has been stopped). */
  done: Promise<{ code: number | null; output: string }>;
  /** Closes the password dialog / ends the command from the app's side (no effect once the supervisor runs). */
  cancel?: () => void;
}
export type ElevatedRunner = (command: string, prompt: string) => ElevatedRun;

export const ELEVATION_CANCELLED = 'Запрос пароля администратора отменён.';
export const ELEVATION_FAILED = 'Не удалось получить права администратора для VPN.';

/** Shows the system password dialog and runs `command` as root. The user confirms it; the app never sees the password. */
export const osascriptElevated: ElevatedRunner = (command, prompt) => {
  let cancel: () => void = () => {};
  const done = new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn(
      '/usr/bin/osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'do shell script (item 1 of argv) with prompt (item 2 of argv) with administrator privileges',
        '-e',
        'end run',
        command,
        prompt,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    cancel = () => child.kill('SIGTERM');
    child.once('error', () => resolve({ code: 1, output: '' }));
    child.once('close', (code) => resolve({ code, output: output.trim() }));
  });
  return { done, cancel: () => cancel() };
};

export interface MacTunEngineOptions {
  /** Directory with the sing-box binary (resources/vpn/sing-box). */
  engineRoot: string;
  /** Directory the app owns (userData/vpn/run): control files of the supervisor live here. */
  runDirectory: string;
  /** Expected SHA-256 of the engine binary; the engine is refused when it is unknown. */
  sha256: () => string | undefined;
  /** Unprivileged runner used for `sing-box check`. */
  checker: Pick<VpnEngineProcess, 'runOnce'>;
  /** Process id of the app: the supervisor stops the engine when it disappears. */
  appPid?: number;
  elevate?: ElevatedRunner;
  isAlive?: (pid: number) => boolean;
  /** Poll interval of the engine output and liveness (ms). */
  pollMs?: number;
  readyTimeoutMs?: number;
  stopTimeoutMs?: number;
  logLines?: number;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to root, which is exactly the supervisor.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** How long the system password dialog may stay open before the start is given up. */
const DIALOG_TIMEOUT_MS = 120_000;
const stopped = (): Error => new Error('Запуск VPN отменён.');
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createMacTunEngine(options: MacTunEngineOptions): VpnEngineProcess {
  const root = path.resolve(options.engineRoot);
  const run = path.resolve(options.runDirectory);
  const files = {
    stop: path.join(run, 'sing-box.stop'),
    log: path.join(run, 'sing-box.log'),
    pid: path.join(run, 'sing-box.pid'),
    exit: path.join(run, 'sing-box.exit'),
    /**
     * Copy of the engine that root reads. The app copies it itself: a root process launched from the app is not
     * allowed into protected folders (Desktop, Documents) where a build may sit, but may read the app's own data.
     */
    engine: path.join(run, 'sing-box-engine'),
  };
  const elevate = options.elevate ?? osascriptElevated;
  const alive = options.isAlive ?? pidAlive;
  const pollMs = options.pollMs ?? 300;
  const readyTimeout = options.readyTimeoutMs ?? 12_000;
  const stopTimeout = options.stopTimeoutMs ?? 15_000;
  const log = new LogBuffer({ maxLines: options.logLines ?? 200 });
  const exits = new Set<(code: number | null) => void>();
  let supervisor: number | null = null;
  let monitor: NodeJS.Timeout | undefined;
  let disposed = false;
  let starting = false;
  let stopping: Promise<void> | null = null;

  const readPid = async (): Promise<number | null> => {
    const value = Number((await readFile(files.pid, 'utf8').catch(() => '')).trim());
    return Number.isInteger(value) && value > 1 ? value : null;
  };

  const readExitCode = async (): Promise<number | null> => {
    const text = (await readFile(files.exit, 'utf8').catch(() => '')).trim();
    return /^\d+$/.test(text) ? Number(text) : null;
  };

  async function clearControlFiles() {
    await Promise.all(Object.values(files).map((file) => rm(file, { force: true })));
  }

  async function resolveEngine(name: string): Promise<string> {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error('Недопустимое имя файла движка.');
    const directory = await realpath(root).catch(() => {
      throw new Error('Движок VPN не установлен.');
    });
    const exe = await realpath(path.join(root, name)).catch(() => {
      throw new Error('Движок VPN не установлен.');
    });
    if (path.dirname(exe) !== directory) throw new Error('Исполняемый файл движка находится вне комплекта.');
    return exe;
  }

  /** Waits until the supervisor of an earlier run (the app crashed and it has not noticed yet) is gone. */
  async function reapPrevious(): Promise<void> {
    const pid = await readPid();
    if (!pid || !alive(pid)) return;
    await writeFile(files.stop, '', { mode: 0o600 });
    const deadline = Date.now() + stopTimeout;
    while (alive(pid) && Date.now() < deadline) await sleep(200);
    if (alive(pid)) throw new Error('Прежний VPN ещё не остановился. Подождите несколько секунд и повторите.');
  }

  /** Streams the lines the supervisor appended to the log file; returns the new offset. */
  async function readNew(offset: number, spec: Pick<VpnEngineSpec, 'keepPattern' | 'secrets' | 'readyPattern'>) {
    let handle;
    let ready = false;
    let protectedReady = false;
    try {
      handle = await open(files.log, 'r');
      const { size } = await handle.stat();
      if (size <= offset) return { offset, ready };
      const buffer = Buffer.alloc(Math.min(size - offset, 1 << 20));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      // Only whole lines: a partial line is read again with the next chunk.
      const end = text.lastIndexOf('\n');
      if (end < 0) return { offset, ready };
      for (const raw of text.slice(0, end).split(/\r\n|\n|\r/)) {
        if (!raw) continue;
        if (spec.readyPattern?.test(raw)) ready = true;
        if (raw === 'fkb-supervisor: protected') protectedReady = true;
        if (spec.keepPattern && !spec.keepPattern.test(raw) && !/^(fkb-supervisor:|ERROR )/.test(raw)) continue;
        log.write('stderr', `${redactSecrets(raw, spec.secrets ?? [])}\n`);
      }
      return { offset: offset + Buffer.byteLength(text.slice(0, end + 1)), ready, protectedReady };
    } catch {
      return { offset, ready };
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  function stop(): Promise<void> {
    if (stopping) return stopping;
    const pid = supervisor;
    if (pid === null) return Promise.resolve();
    stopping = (async () => {
      if (alive(pid)) {
        await writeFile(files.stop, '', { mode: 0o600 }).catch(() => undefined);
        const deadline = Date.now() + stopTimeout;
        while (alive(pid) && Date.now() < deadline) await sleep(150);
        if (alive(pid)) {
          // The supervisor is root's. Ask once more, with the system dialog, rather than leave a live tunnel.
          await elevate(`/bin/kill -TERM ${pid}`, 'F__K Blocks остановит VPN.').done.catch(() => undefined);
          const second = Date.now() + 5_000;
          while (alive(pid) && Date.now() < second) await sleep(150);
        }
      }
      if (alive(pid)) throw new Error('Служба VPN ещё работает. Повторите отключение.');
      await rm(files.engine, { force: true }).catch(() => undefined);
      if (supervisor === pid) supervisor = null;
      if (monitor) clearInterval(monitor);
      monitor = undefined;
    })().finally(() => {
      stopping = null;
    });
    return stopping;
  }

  return {
    async start(spec, signal) {
      if (disposed) throw new Error('Управление VPN уже завершено.');
      if (signal.aborted) throw stopped();
      if (supervisor !== null || starting) throw new Error('VPN уже запущен или запускается.');
      starting = true;
      try {
        const exe = await resolveEngine(spec.executable);
        const sha = options.sha256();
        if (!sha || !/^[0-9a-f]{64}$/.test(sha))
          throw new Error('Движок VPN не прошёл проверку целостности: нет закреплённой контрольной суммы.');
        const flag = spec.args.indexOf('-c');
        const config = flag >= 0 ? spec.args[flag + 1] : undefined;
        if (!config || !path.isAbsolute(config)) throw new Error('Не найден путь к конфигурации VPN.');
        await mkdir(run, { recursive: true, mode: 0o700 });
        await reapPrevious();
        await clearControlFiles();
        await copyFile(exe, files.engine, constants.COPYFILE_FICLONE);
        await chmod(files.engine, 0o700);
        await writeFile(files.log, '', { mode: 0o600 });
        if (signal.aborted) throw stopped();
        log.note('--- запуск VPN ---');
        const command = buildSupervisorCommand(
          [
            String(options.appPid ?? process.pid),
            files.stop,
            files.log,
            files.pid,
            files.exit,
            files.engine,
            sha,
            config,
          ],
          spec.macKillSwitch,
        );
        const elevation = elevate(
          command,
          spec.macKillSwitch
            ? 'F__K Blocks включит VPN и Kill Switch для всего Mac. Прямой доступ к сети будет ограничен.'
            : 'F__K Blocks включит VPN: создаст сетевой туннель.',
        );
        let ended: { code: number | null; output: string } | null = null;
        void elevation.done.then((result) => (ended = result));
        // The password dialog is open until the user answers; the supervisor writes its pid first thing after that.
        let pid: number | null = null;
        const dialogDeadline = Date.now() + DIALOG_TIMEOUT_MS;
        while (pid === null && !ended && !signal.aborted && Date.now() < dialogDeadline) {
          pid = await readPid();
          if (pid === null) await sleep(100);
        }
        if (pid === null) pid = await readPid();
        if (pid !== null && signal.aborted) {
          supervisor = pid;
          throw stopped();
        }
        if (pid === null) {
          elevation.cancel?.();
          const finished = ended as { code: number | null; output: string } | null;
          const tail = (await readFile(files.log, 'utf8').catch(() => '')).trim().split('\n').slice(-5).join(' | ');
          if (finished)
            log.note(`supervisor did not start: ${tail || 'no output'}; osascript: ${finished.output || 'no output'}`);
          await clearControlFiles();
          if (signal.aborted) throw stopped();
          throw new Error(
            finished && /-128|cancel/i.test(finished.output)
              ? ELEVATION_CANCELLED
              : finished
                ? ELEVATION_FAILED
                : 'Не удалось запустить движок VPN.',
          );
        }
        supervisor = pid;

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          let engineReady = false,
            filterReady = !spec.macKillSwitch,
            reportedCrash = false;
          let offset = 0;
          let busy = false;
          const began = Date.now();
          const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            if (error) reject(error);
            else resolve();
          };
          const onAbort = () => void stop().then(() => finish(stopped()), finish);
          signal.addEventListener('abort', onAbort, { once: true });
          const tick = async () => {
            if (busy) return;
            busy = true;
            try {
              await poll();
            } finally {
              busy = false;
            }
          };
          const notifyExit = (code: number | null) => {
            for (const listener of exits) {
              try {
                listener(code);
              } catch {
                /* listener errors must not affect cleanup */
              }
            }
          };
          const poll = async () => {
            const next = await readNew(offset, spec);
            offset = next.offset;
            engineReady ||= next.ready;
            filterReady ||= !!next.protectedReady;
            const exitCode =
              spec.macKillSwitch && !reportedCrash && !stopping && alive(pid) ? await readExitCode() : null;
            if (exitCode !== null) {
              reportedCrash = true;
              if (!settled) finish(new Error('VPN остановился во время запуска Kill Switch.'));
              else notifyExit(exitCode);
              return;
            }
            if (!settled && engineReady && filterReady && alive(pid)) {
              await rm(files.engine, { force: true });
              finish();
            }
            if (supervisor === pid && !alive(pid)) {
              const code = await readExitCode();
              if (monitor) clearInterval(monitor);
              monitor = undefined;
              supervisor = null;
              log.flush();
              log.note(`--- VPN остановлен, код ${code === null ? 'нет' : code} ---`);
              await clearControlFiles();
              if (!reportedCrash) notifyExit(code);
              finish(
                new Error(
                  spec.macKillSwitch
                    ? 'Не удалось включить VPN и Kill Switch. Проверьте журнал и состояние сетевого фильтра.'
                    : 'Движок VPN завершился до подтверждения запуска.',
                ),
              );
            } else if (!settled && Date.now() - began > readyTimeout) {
              if (spec.macKillSwitch) return finish(new Error('Не удалось подтвердить запуск VPN и Kill Switch.'));
              // Alive but silent: count it as started, like the other engines do.
              finish();
            }
          };
          monitor = setInterval(() => void tick(), pollMs);
        });
      } catch (error) {
        if (supervisor !== null) await stop().catch(() => undefined);
        throw error;
      } finally {
        starting = false;
      }
    },

    runOnce(spec, timeoutMs): Promise<RunOnceResult> {
      return options.checker.runOnce(spec, timeoutMs);
    },

    stop,
    async dispose() {
      disposed = true;
      await stop();
      exits.clear();
    },
    isRunning() {
      return supervisor !== null && alive(supervisor);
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
