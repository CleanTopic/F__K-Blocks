import { buildDomainAuto, buildPreset2 } from '../engine/preset2';
import { buildAppAuto } from '../engine/app-profile';
import { createFlowOwner } from './flow-owner';
import type { AppScope } from './orchestrator';
import type { DomainSearch } from './domain-search';
import { execFile, spawn as defaultSpawn, type ChildProcess } from 'node:child_process';
import { access, realpath, lstat } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import path from 'node:path';
import type { HostlistFiles } from '../engine/hostlists';
import { buildGeneratedStrategy, buildStrategies } from '../engine/strategies';
import { isProcessElevated } from './elevation';
import { LogBuffer } from './log-buffer';
import { MAC_PROXY_PORT, macStrategies } from '../engine/macos';
import { forgetPid, reapOrphan, reapOrphanImage, recordPid } from './orphan-process';
import { verifyPinnedFiles } from './integrity';
import { ZAPRET2_HASHES } from './integrity.generated';
import { TUN_ADDRESS } from '../vpn/singbox-config';

// Leave packets between Windows and sing-box intact. Direct connections are handled on egress.
const [tun4, tun6] = TUN_ADDRESS.map((cidr) => cidr.split('/')[0]);
const skipTunnel = `--wf-raw-filter=(ip and ip.SrcAddr != ${tun4} and ip.DstAddr != ${tun4}) or (ipv6 and ipv6.SrcAddr != ${tun6} and ipv6.DstAddr != ${tun6})`;

/** Desync chains of an automatically found strategy. */
export interface GeneratedChains {
  name: string;
  args: readonly string[];
  httpArgs?: readonly string[] | null;
  quicArgs?: readonly string[] | null;
}

export interface EngineProcess {
  /**
   * `generated` selects a strategy of the automatic search instead of a built-in one by `id`; each chain
   * (`args`: TLS, `httpArgs`, `quicArgs`) must be an allowlisted candidate of its protocol (src/engine/blockcheck),
   * otherwise start() fails before any process is spawned.
   */
  start(id: string, signal: AbortSignal, generated?: GeneratedChains, scope?: AppScope): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  isRunning(): boolean;
  /** Synchronous last resort for a hung shutdown: kills the child at once without waiting for it. */
  killNow?(): void;
  onExit(listener: (code: number | null) => void): () => void;
  /** Recent winws2 stdout/stderr lines (bounded ring buffer) for diagnostics. */
  getLog(): string[];
  /** Subscribes to new log lines; returns an unsubscribe function. */
  onLog(listener: (line: string) => void): () => void;
  /** True when the last start() saw the engine's own "ready" line (not just a spawned process). */
  readyConfirmed?(): boolean;
}

/** winws2 prints this once WinDivert is open and capture has begun (strings of winws2.exe v1.0.4). */
export const WINWS2_READY_PATTERN = /windivert initialized/i;

export const NOT_ELEVATED_MESSAGE =
  'Для работы движка нужны права администратора. Запустите F__K Blocks от имени администратора.';

/**
 * Owns exactly one bundled winws2 child. It never searches for or terminates other processes.
 * The packaged exe carries a requireAdministrator manifest (scripts/set-admin-manifest.ps1), so the
 * child inherits an elevated token; on Windows start() still fails closed with a clear message if not elevated.
 */
export function createEngineProcess(
  root: string,
  luaArgs: string[],
  hostlists: () => HostlistFiles,
  pidFile?: string,
  domainSearch?: DomainSearch,
): EngineProcess {
  const ensureElevated = process.platform === 'win32' ? () => isProcessElevated() : undefined;
  return createEngineProcessWith(root, luaArgs, defaultSpawn, {
    ensureElevated,
    domainSearch,
    hostlists,
    integrity: ZAPRET2_HASHES,
    pidFile,
    readyPattern: WINWS2_READY_PATTERN,
  });
}

export interface EngineProcessOptions {
  flowOwner?: typeof createFlowOwner;
  domainSearch?: Pick<DomainSearch, 'seedArgs' | 'observe'>;
  /** Paths of the generated hostlists for the run being started (read at every start()). */
  hostlists?: () => HostlistFiles;
  /** Resolves false when the engine cannot run because the app lacks administrator rights. */
  ensureElevated?: () => Promise<boolean>;
  logLines?: number;
  macos?: boolean;
  macProxyPort?: number;
  /** Waits for a polite kill before force-killing, and for the force-kill to take effect (ms). */
  stopTimeoutMs?: number;
  forceTimeoutMs?: number;
  /** Force-kills a process by pid (Windows: taskkill); injectable for tests. */
  forceKill?: (pid: number | undefined) => Promise<void>;
  /** Expected SHA-256 of every engine file (relative path -> hex), checked right before each spawn. */
  integrity?: Readonly<Record<string, string>>;
  /** File recording the engine pid so a leftover from a crashed run can be ended at the next start (tpws / winws2). */
  pidFile?: string;
  /** Windows: ends an orphaned winws2 named by the pid file when it runs exactly `image`; injectable for tests. */
  reapOrphan?: (pidFile: string, image: string) => Promise<boolean>;
  /**
   * Output line that means the engine really captures traffic. start() then waits for it (up to `readyTimeoutMs`)
   * instead of returning at the `spawn` event, when WinDivert is not open yet and an early probe would pass unprocessed.
   */
  readyPattern?: RegExp;
  readyTimeoutMs?: number;
}

type SpawnFn = typeof defaultSpawn;
/** Injectable process factory for lifecycle tests; production uses createEngineProcess. */
export function createEngineProcessWith(
  root: string,
  luaArgs: string[],
  spawnProcess: SpawnFn,
  options: EngineProcessOptions = {},
): EngineProcess {
  if (!path.isAbsolute(root)) throw new Error('Путь к встроенному движку должен быть абсолютным.');
  const engineRoot = path.resolve(root);
  const macPort = options.macProxyPort ?? MAC_PROXY_PORT;
  const executableName = options.macos ? 'tpws' : 'winws2.exe';
  const executable = path.join(engineRoot, executableName);
  let child: ChildProcess | null = null;
  let disposed = false;
  let generation = 0;
  let starting = false;
  let stopping: Promise<void> | null = null;
  let ready = false;
  const exits = new Set<(code: number | null) => void>();
  let acceptingSignals = false;
  let appSignal: ((line: string) => void) | undefined;
  const log = new LogBuffer({
    maxLines: options.logLines,
    consume: (line) => {
      if (!line.startsWith('FKB_')) return false;
      if (appSignal) appSignal(line);
      else if (acceptingSignals) options.domainSearch?.observe(line);
      return true;
    },
  });
  const stopTimeoutMs = options.stopTimeoutMs ?? 5000;
  const forceTimeoutMs = options.forceTimeoutMs ?? 3000;
  const stopped = (): Error => new Error('Запуск движка отменён.');

  const exited = (target: ChildProcess) => target.exitCode !== null || target.signalCode !== null;
  const waitForExit = (target: ChildProcess, ms: number) =>
    new Promise<boolean>((resolve) => {
      if (exited(target)) return resolve(true);
      const done = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        target.removeListener('exit', done);
        resolve(exited(target));
      }, ms);
      target.once('exit', done);
    });

  /**
   * Ends the child. The child stays tracked until it has really exited: after a polite kill that is ignored the
   * process is force-killed, and only a process that still lives after that makes stop() fail (a later start()
   * then refuses instead of launching a second engine next to the survivor).
   */
  async function stop(): Promise<void> {
    if (stopping) return stopping;
    const process = child;
    if (!process) return;
    stopping = (async () => {
      if (!exited(process)) {
        process.kill();
        if (!(await waitForExit(process, stopTimeoutMs))) {
          process.kill('SIGKILL');
          await (options.forceKill ?? defaultForceKill)(process.pid).catch(() => undefined);
          if (!(await waitForExit(process, forceTimeoutMs)))
            throw new Error('Не удалось остановить процесс движка. Завершите его вручную в диспетчере задач.');
        }
      }
      if (child === process) child = null;
    })().finally(() => {
      stopping = null;
    });
    return stopping;
  }

  return {
    async start(id, signal, generated, scope) {
      if (disposed) throw new Error('Управление движком уже завершено.');
      if (signal.aborted) throw stopped();
      if (child || starting)
        throw new Error('Движок уже запущен или запускается; дождитесь завершения текущего запуска.');
      starting = true;
      let owner: Awaited<ReturnType<typeof createFlowOwner>> | undefined;
      try {
        if (!options.hostlists) throw new Error('Списки доменов для движка не подготовлены.');
        const hostlists = options.hostlists();
        if (options.macos && generated) throw new Error('Автоматически найденные стратегии недоступны для tpws.');
        let strategy;
        acceptingSignals = false;
        if (scope || id === 'app-auto') {
          if (options.macos || generated || id !== 'app-auto' || !scope?.files.length)
            throw new Error('Для запуска zapret выберите приложения Windows.');
          strategy = buildAppAuto(
            engineRoot,
            luaArgs,
            hostlists,
            options.domainSearch?.seedArgs() ?? [],
            scope.exclude,
          );
        } else if (!options.macos && !generated && id === 'domain-auto' && options.domainSearch) {
          strategy = buildDomainAuto(engineRoot, luaArgs, hostlists, [
            '--lua-init=@' + path.join(engineRoot, 'lua', 'zapret-auto.lua'),
            ...options.domainSearch.seedArgs(),
            '--lua-init=@' + path.join(engineRoot, 'lua', 'fkb-auto.lua'),
          ]);
          acceptingSignals = true;
        } else if (!options.macos && !generated && id === 'preset2') {
          strategy = buildPreset2(engineRoot, luaArgs, hostlists);
        } else if (generated) {
          try {
            strategy = buildGeneratedStrategy(engineRoot, luaArgs, hostlists, { id, ...generated });
          } catch {
            throw new Error('Параметры найденной стратегии не прошли проверку.');
          }
        } else {
          strategy = (options.macos ? macStrategies() : buildStrategies(engineRoot, luaArgs, hostlists)).find(
            (item) => item.id === id,
          );
          if (!strategy) throw new Error('Неизвестная стратегия запуска.');
          if (options.macos) {
            strategy = {
              ...strategy,
              args: [
                ...strategy.args,
                `--socks`,
                `--bind-addr=127.0.0.1`,
                `--port=${macPort}`,
                `--hostlist=${hostlists.tls}`,
                ...(hostlists.exclude ? [`--hostlist-exclude=${hostlists.exclude}`] : []),
              ],
            };
          }
        }
        const canonicalRoot = await realpath(engineRoot);
        const canonicalExe = await realpath(executable).catch(() => {
          throw new Error(`Не найден встроенный исполняемый файл ${executableName}.`);
        });
        if (
          path.dirname(canonicalExe) !== canonicalRoot ||
          (options.macos && (!(await lstat(executable)).isFile() || (await lstat(engineRoot)).isSymbolicLink()))
        )
          throw new Error('Исполняемый файл движка находится вне комплекта.');
        await access(canonicalExe).catch(() => {
          throw new Error(`Нет доступа к встроенному ${executableName}.`);
        });
        if (options.ensureElevated && !(await options.ensureElevated())) throw new Error(NOT_ELEVATED_MESSAGE);
        if (options.integrity) await verifyPinnedFiles(canonicalRoot, options.integrity, [executableName]);
        if (options.pidFile) {
          const reap = options.macos
            ? reapOrphan(options.pidFile, macPort)
            : (options.reapOrphan ?? reapOrphanImage)(options.pidFile, canonicalExe);
          await reap.catch(() => false);
        }
        if (options.macos) await assertPortFree(macPort);
        if (scope) owner = await (options.flowOwner ?? createFlowOwner)(scope.files, signal);
        if (signal.aborted || disposed) throw stopped();
        const current = ++generation;
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', abort);
            error ? reject(error) : resolve();
          };
          const abort = () => {
            void stop()
              .catch(() => undefined)
              .finally(() => finish(stopped()));
          };
          signal.addEventListener('abort', abort, { once: true });
          try {
            const args = options.macos ? strategy.args : [skipTunnel, ...strategy.args];
            const process = spawnProcess(canonicalExe, args, {
              cwd: canonicalRoot,
              shell: false,
              windowsHide: true,
              stdio: [scope ? 'pipe' : 'ignore', 'pipe', 'pipe'],
            });
            log.note(`--- запуск стратегии ${id} ---`);
            const spawnedAt = Date.now();
            ready = false;
            let readyTail = '';
            let driverReady = !options.readyPattern;
            let scopeReady = !scope;
            let readyTimer: NodeJS.Timeout | undefined;
            const markReady = (note: string) => {
              clearTimeout(readyTimer);
              if (child !== process || settled) return;
              if (scope && (!scopeReady || !driverReady)) {
                process.kill();
                finish(new Error('Не удалось подтвердить запуск фильтра приложений zapret.'));
                return;
              }
              ready = note === 'ready';
              log.note(
                ready
                  ? `--- движок готов через ${Date.now() - spawnedAt} мс ---`
                  : `--- движок не сообщил о готовности за ${Date.now() - spawnedAt} мс, продолжаем ---`,
              );
              finish();
            };
            const watchReady = (chunk: Buffer | string) => {
              if (!options.readyPattern || ready || settled) return;
              // A line may arrive split between two chunks.
              readyTail = (readyTail + String(chunk)).slice(-400);
              if (options.readyPattern.test(readyTail)) driverReady = true;
              if (driverReady && scopeReady) markReady('ready');
            };
            if (scope && owner) {
              const resolver = owner;
              const fail = () => {
                if (child === process && !exited(process)) process.kill();
              };
              process.stdin?.on('error', fail);
              const reply = (selected: boolean) => {
                if (child !== process || exited(process)) return;
                if (!process.stdin?.writable || resolver.closed) return fail();
                process.stdin.write(selected ? '1\n' : '0\n');
              };
              appSignal = (line) => {
                if (child !== process) return;
                if (line === 'FKB_LINK') return reply(true);
                if (line === 'FKB_APP_READY') {
                  scopeReady = true;
                  if (driverReady) markReady('ready');
                }
                const success = /^FKB_OK [a-zA-Z0-9._-]{1,253} ([1-6])$/.exec(line);
                if (success) scope.onStrategy?.(Number(success[1]));
                if (line.startsWith('FKB_FLOW ')) {
                  void resolver
                    .lookup(line.slice(9), scope.exclude)
                    .then((selected) => {
                      reply(selected);
                      if (selected && child === process) scope.onMatch();
                    })
                    .catch(fail);
                }
              };
              process.once('close', () => {
                resolver.close();
                if (generation === current) appSignal = undefined;
              });
            } else appSignal = undefined;
            process.stdout?.on('data', (chunk: Buffer | string) => {
              if (current !== generation) return;
              log.write('stdout', chunk);
              watchReady(chunk);
            });
            process.stderr?.on('data', (chunk: Buffer | string) => {
              if (current !== generation) return;
              log.write('stderr', chunk);
              watchReady(chunk);
            });
            child = process;
            if (options.pidFile) void recordPid(options.pidFile, process.pid).catch(() => undefined);
            process.once('error', () => {
              if (child === process) {
                child = null;
              }
              finish(new Error(`Не удалось запустить встроенный движок ${options.macos ? 'macOS' : 'Windows'}.`));
            });
            process.once('spawn', () => {
              if (current !== generation || signal.aborted) {
                void stop()
                  .catch(() => undefined)
                  .finally(() => finish(stopped()));
                return;
              }
              if (options.macos) {
                void waitForPort(macPort, signal, () => child === process).then(
                  () => finish(),
                  (error) => {
                    if (!settled && child === process)
                      void stop()
                        .catch(() => undefined)
                        .finally(() => finish(error));
                  },
                );
              } else if (options.readyPattern || scope) {
                readyTimer = setTimeout(() => markReady('timeout'), options.readyTimeoutMs ?? 5000);
              } else finish();
            });
            process.once('close', () => log.flush());
            process.once('exit', (code) => {
              owner?.close();
              if (child === process) {
                child = null;
              }
              if (options.pidFile) void forgetPid(options.pidFile).catch(() => undefined);
              log.flush();
              log.note(`--- движок завершился, код ${code === null ? 'нет' : code} ---`);
              for (const listener of exits) {
                try {
                  listener(code);
                } catch {
                  /* listener errors must not affect process cleanup */
                }
              }
              clearTimeout(readyTimer);
              if (!settled)
                finish(signal.aborted ? stopped() : new Error('Движок завершился до подтверждения запуска.'));
            });
          } catch {
            finish(new Error('Не удалось создать процесс встроенного движка.'));
          }
        });
      } catch (error) {
        owner?.close();
        throw error;
      } finally {
        starting = false;
      }
    },
    stop,
    async dispose() {
      disposed = true;
      generation++;
      await stop();
      exits.clear();
    },
    killNow() {
      const current = child;
      if (!current || exited(current)) return;
      try {
        current.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      void (options.forceKill ?? defaultForceKill)(current.pid).catch(() => undefined);
    },
    isRunning() {
      return child !== null && child.exitCode === null && child.signalCode === null;
    },
    readyConfirmed() {
      return ready && child !== null;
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

/** `taskkill /PID <pid> /T /F` with fixed arguments (no shell); other systems are covered by SIGKILL already. */
function defaultForceKill(pid: number | undefined): Promise<void> {
  if (!pid || process.platform !== 'win32') return Promise.resolve();
  const taskkill = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', 'taskkill.exe');
  return new Promise((resolve) => {
    execFile(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve());
  });
}

function assertPortFree(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(
        Object.assign(
          new Error(`Не удалось открыть локальный порт ${port}. Проверьте, свободен ли он.`, { cause: error }),
          { code: error.code },
        ),
      );
    });
    server.listen(port, '127.0.0.1', () => server.close((error) => (error ? reject(error) : resolve())));
  });
}

async function waitForPort(port: number, signal: AbortSignal, ownsChild: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!signal.aborted && ownsChild() && Date.now() < deadline) {
    const ready = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port });
      const finish = (ok: boolean) => {
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(300, () => finish(false));
      socket.once('error', () => finish(false));
      socket.once('close', () => resolve(false));
      socket.once('connect', () => socket.write(Buffer.from([5, 1, 0])));
      let greeting = Buffer.alloc(0);
      socket.on('data', (data) => {
        greeting = Buffer.concat([greeting, Buffer.from(data)]);
        if (greeting.length >= 2) finish(greeting[0] === 5 && greeting[1] === 0);
      });
    });
    if (ready && !signal.aborted && ownsChild()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Локальный SOCKS5-прокси не запустился.');
}

export function createMacEngineProcess(
  root: string,
  hostlists: () => HostlistFiles,
  macProxyPort?: number,
  pidFile?: string,
): EngineProcess {
  return createEngineProcessWith(root, [], defaultSpawn, {
    macos: true,
    hostlists,
    macProxyPort,
    pidFile,
  });
}
