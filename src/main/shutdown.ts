/**
 * Runs `orderly` at most once. If it has not finished within `deadlineMs`, `killNow` is called (synchronous, kills
 * the engines outright) and the returned promise resolves anyway, so the caller can always exit.
 */
export function createShutdown(orderly: () => Promise<void>, killNow: () => void, deadlineMs: number) {
  let shutdown: Promise<{ timedOut: boolean }> | null = null;
  return {
    run(): Promise<{ timedOut: boolean }> {
      shutdown ??= new Promise((resolve) => {
        const deadline = setTimeout(() => {
          try {
            killNow();
          } catch {
            /* nothing more can be done at exit */
          }
          resolve({ timedOut: true });
        }, deadlineMs);
        void orderly()
          .catch(() => undefined)
          .finally(() => {
            clearTimeout(deadline);
            resolve({ timedOut: false });
          });
      });
      return shutdown;
    },
    get started(): boolean {
      return shutdown !== null;
    },
  };
}
