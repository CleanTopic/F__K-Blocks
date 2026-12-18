import type { EngineProcess } from './engine-process';

/** Fail closed until the privileged helper is installed and authenticated. */
export function createElevatedEngine(_root: string, _luaArgs: string[]): EngineProcess {
  let disposed = false;
  return {
    async start(_id: string, signal: AbortSignal): Promise<void> {
      if (disposed) throw new Error('Управление движком уже завершено.');
      if (signal.aborted) throw new Error('Запуск движка отменён.');
      throw new Error('Безопасный запуск с правами администратора пока недоступен.');
    },
    async stop() {},
    async dispose() { disposed = true; },
    isRunning() { return false; },
    onExit() { return () => {}; },
  };
}
