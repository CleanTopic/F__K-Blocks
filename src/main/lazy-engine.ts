import type { EngineProcess, GeneratedChains } from './engine-process';

/**
 * The engine factory needs the bundled root and Lua init arguments, which come from the (async) installation
 * inspection. The proxy creates the real engine on first start and delegates to it.
 * Each listener remembers its subscription on the inner engine (null until that exists), so unsubscribing through
 * the proxy also detaches it from the inner engine.
 */
export function createLazyEngine(create: () => Promise<EngineProcess>): EngineProcess {
  let inner: EngineProcess | null = null;
  let disposed = false;
  const exits = new Map<(code: number | null) => void, (() => void) | null>();
  const logListeners = new Map<(line: string) => void, (() => void) | null>();
  return {
    async start(id: string, signal: AbortSignal, generated?: GeneratedChains) {
      if (disposed) throw new Error('Управление движком уже завершено.');
      if (!inner) {
        const created = await create();
        inner = created;
        for (const listener of exits.keys()) exits.set(listener, created.onExit(listener));
        for (const listener of logListeners.keys()) logListeners.set(listener, created.onLog(listener));
      }
      await inner.start(id, signal, generated);
    },
    async stop() {
      await inner?.stop();
    },
    async dispose() {
      disposed = true;
      await inner?.dispose();
      for (const off of [...exits.values(), ...logListeners.values()]) off?.();
      exits.clear();
      logListeners.clear();
    },
    killNow() {
      inner?.killNow?.();
    },
    isRunning() {
      return inner?.isRunning() ?? false;
    },
    onExit(listener) {
      exits.set(listener, inner ? inner.onExit(listener) : null);
      return () => {
        exits.get(listener)?.();
        exits.delete(listener);
      };
    },
    readyConfirmed() {
      return inner?.readyConfirmed?.() ?? false;
    },
    getLog() {
      return inner?.getLog() ?? [];
    },
    onLog(listener) {
      logListeners.set(listener, inner ? inner.onLog(listener) : null);
      return () => {
        logListeners.get(listener)?.();
        logListeners.delete(listener);
      };
    },
  };
}
