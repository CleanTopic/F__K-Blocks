/** The part of a BrowserWindow this needs; a plain EventEmitter satisfies it in tests. */
export interface ReadyWindow {
  once(event: 'ready-to-show' | 'closed', listener: () => void): unknown;
  removeListener(event: 'ready-to-show' | 'closed', listener: () => void): unknown;
}

/** Longest the start of zapret waits for the first paint of the window. */
export const WINDOW_READY_TIMEOUT_MS = 15_000;

/**
 * Resolves when the window has painted (`ready-to-show`), was closed, or `timeoutMs` has passed, whichever is first;
 * `onTimeout` is called only in the last case. Starting zapret depends on this: a window that never reports its first
 * paint (a GPU process that cannot start, a session without a visible desktop) must not leave the user unprotected.
 */
export function whenWindowReady(window: ReadyWindow, timeoutMs: number, onTimeout?: () => void): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeListener('ready-to-show', done);
      window.removeListener('closed', done);
      resolve();
    };
    const timer = setTimeout(() => {
      onTimeout?.();
      done();
    }, timeoutMs);
    window.once('ready-to-show', done);
    window.once('closed', done);
  });
}
