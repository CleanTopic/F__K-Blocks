import { spawn as defaultSpawn, type ChildProcess } from 'node:child_process';
import { access, constants, realpath } from 'node:fs/promises';
import path from 'node:path';
import { buildStrategies } from '../engine/strategies';
import { app } from 'electron';
import { createElevatedEngine } from './elevated-engine';

export interface EngineProcess {
  start(id: string, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  isRunning(): boolean;
  onExit(listener: (code: number | null) => void): () => void;
}

/** Owns exactly one bundled winws2 child. It never searches for or terminates other processes. */
export function createEngineProcess(root: string, luaArgs: string[]): EngineProcess {
  if (process.platform === 'win32' && app.isPackaged && !isAdministrator()) return createElevatedEngine(root, luaArgs);
  return createEngineProcessWith(root, luaArgs, defaultSpawn);
}

let adminCheck: boolean | undefined;
function isAdministrator(): boolean {
  if (adminCheck !== undefined) return adminCheck;
  try {
    // Built-in Windows API check; does not spawn a shell or prompt for elevation.
    const shell = require('node:child_process') as typeof import('node:child_process');
    const result = shell.execFileSync('whoami.exe', ['/groups'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    adminCheck = /S-1-5-32-544\s/.test(result);
  } catch { adminCheck = false; }
  return adminCheck;
}

type SpawnFn = typeof defaultSpawn;
/** Injectable process factory for lifecycle tests; production uses createEngineProcess. */
export function createEngineProcessWith(root: string, luaArgs: string[], spawnProcess: SpawnFn): EngineProcess {
  if (!path.isAbsolute(root)) throw new Error('Путь к встроенному движку должен быть абсолютным.');
  const engineRoot = path.resolve(root);
  const executable = path.join(engineRoot, 'winws2.exe');
  let child: ChildProcess | null = null;
  let activeId: string | null = null;
  let disposed = false;
  let generation = 0;
  let starting = false;
  let stopping: Promise<void> | null = null;
  const exits = new Set<(code: number | null) => void>();
  const stopped = (): Error => new Error('Запуск движка отменён.');

  async function stop(): Promise<void> {
    if (stopping) return stopping;
    const process = child;
    if (!process) return;
    stopping = (async () => {
      if (process.exitCode === null && process.signalCode === null) {
        process.kill();
        await new Promise<void>(resolve => {
          if (process.exitCode !== null || process.signalCode !== null) return resolve();
          const done = () => { clearTimeout(timer); resolve(); };
          const timer = setTimeout(() => { process.removeListener('exit', done); resolve(); }, 5000);
          process.once('exit', done);
        });
      }
      if (child === process) { child = null; activeId = null; }
    })().finally(() => { stopping = null; });
    return stopping;
  }

  return {
    async start(id, signal) {
      if (disposed) throw new Error('Управление движком уже завершено.');
      if (signal.aborted) throw stopped();
      if (child || starting) throw new Error('Движок уже запущен или запускается; дождитесь завершения текущего запуска.');
      starting = true;
      try {
      const strategies = buildStrategies(engineRoot, luaArgs);
      const strategy = strategies.find(item => item.id === id);
      if (!strategy) throw new Error('Неизвестная стратегия запуска.');
      const canonicalRoot = await realpath(engineRoot);
      const canonicalExe = await realpath(executable).catch(() => { throw new Error('Не найден встроенный исполняемый файл winws2.exe.'); });
      if (path.dirname(canonicalExe) !== canonicalRoot) throw new Error('Исполняемый файл движка находится вне комплекта.');
      await access(canonicalExe).catch(() => { throw new Error('Нет доступа к встроенному winws2.exe.'); });
      const current = ++generation;
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = (error?: Error) => { if (settled) return; settled = true; signal.removeEventListener('abort', abort); error ? reject(error) : resolve(); };
        const abort = () => { void stop().finally(() => finish(stopped())); };
        signal.addEventListener('abort', abort, { once: true });
        try {
          const process = spawnProcess(canonicalExe, strategy.args, { cwd: canonicalRoot, shell: false, windowsHide: true, stdio: 'ignore' });
          child = process; activeId = id;
          process.once('error', () => { if (child === process) { child = null; activeId = null; } finish(new Error('Не удалось запустить встроенный движок Windows.')); });
          process.once('spawn', () => {
            if (current !== generation || signal.aborted) { void stop().finally(() => finish(stopped())); return; }
            finish();
          });
          process.once('exit', code => {
            if (child === process) { child = null; activeId = null; }
            for (const listener of exits) { try { listener(code); } catch { /* listener errors must not affect process cleanup */ } }
            if (!settled) finish(new Error('Движок завершился до подтверждения запуска.'));
          });
        } catch { finish(new Error('Не удалось создать процесс встроенного движка.')); }
      });
      } finally { starting = false; }
    },
    stop,
    async dispose() { disposed = true; generation++; await stop(); exits.clear(); },
    isRunning() { return child !== null && child.exitCode === null && child.signalCode === null; },
    onExit(listener) { exits.add(listener); return () => exits.delete(listener); },
  };
}
