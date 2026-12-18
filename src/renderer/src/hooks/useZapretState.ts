import { useEffect, useState } from 'react';
import type { ZapretState } from '../../../shared/contracts';
import { strings } from '../strings';

export const INITIAL_STATE: ZapretState = {
  phase: 'checking',
  enabled: false,
  detail: strings.errors.initialDetail,
  strategy: null,
  progress: null,
  report: null,
  results: [],
  generatedStrategy: null,
};

const UNAVAILABLE_STATE: ZapretState = { ...INITIAL_STATE, phase: 'error', detail: strings.errors.apiUnavailable };
const FAILED_STATE: ZapretState = { ...INITIAL_STATE, phase: 'error', detail: strings.errors.stateFailed };

export interface ZapretStateHandle {
  /** Current application state (always defined; error state when the preload API is missing). */
  state: ZapretState;
  /** Replace the state with a fresh value, e.g. the result of `setEnabled`. */
  applyState: (next: ZapretState) => void;
}

/**
 * Subscribes to `window.zapret` state updates.
 *
 * A push from `onState` always wins over the initial `getState()` response, so a late response
 * never overwrites newer data. When the API is not exposed by the preload script the hook
 * returns an error state derived during render (no setState inside the effect).
 */
export function useZapretState(): ZapretStateHandle {
  const api = window.zapret;
  // The preload may fail to expose the API; the declared type cannot express that.
  const available = typeof api?.getState === 'function' && typeof api.onState === 'function';
  const [state, setState] = useState<ZapretState>(INITIAL_STATE);

  useEffect(() => {
    if (!available) return;
    let active = true;
    let received = false;
    const unsubscribe = api.onState((value) => {
      received = true;
      if (active) setState(value);
    });
    api
      .getState()
      .then((value) => {
        if (active && !received) setState(value);
      })
      .catch(() => {
        if (active && !received) setState(FAILED_STATE);
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api, available]);

  return { state: available ? state : UNAVAILABLE_STATE, applyState: setState };
}
