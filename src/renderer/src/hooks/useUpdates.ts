import { useCallback, useEffect, useState } from 'react';
import type { UpdateState } from '../../../shared/contracts';

const NONE: UpdateState = { status: 'none' };

/** Result of the last manual check that the banner cannot show: the settings row reports it. */
export type CheckOutcome = 'latest' | 'found' | 'error' | null;

export interface UpdatesHandle {
  /** Announced release, or `none`. Never `error`: failures of the automatic check are silent. */
  update: UpdateState;
  checking: boolean;
  outcome: CheckOutcome;
  checkError?: string;
  checkNow: () => Promise<void>;
  openRelease: () => Promise<void>;
  hide: () => Promise<void>;
}

/**
 * Update state over `window.zapret`. A missing API (old preload, tests) means "no update":
 * the update feature must never break the rest of the screen.
 */
export function useUpdates(): UpdatesHandle {
  const api = window.zapret;
  const available = typeof api?.getUpdateState === 'function' && typeof api.onUpdateState === 'function';
  const [update, setUpdate] = useState<UpdateState>(NONE);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string>();
  const [outcome, setOutcome] = useState<CheckOutcome>(null);

  useEffect(() => {
    if (!available) return;
    let active = true;
    let received = false;
    const unsubscribe = api.onUpdateState((value) => {
      received = true;
      if (active) setUpdate(value.status === 'available' ? value : NONE);
    });
    api
      .getUpdateState()
      .then((value) => {
        if (active && !received && value.status === 'available') setUpdate(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api, available]);

  const checkNow = useCallback(async () => {
    const current = window.zapret;
    setCheckError(undefined);
    if (typeof current?.checkForUpdates !== 'function') return setOutcome('error');
    setChecking(true);
    setOutcome(null);
    try {
      const result = await current.checkForUpdates();
      if (result.status === 'error') setCheckError(result.message);
      else setUpdate(result.status === 'available' ? result : NONE);
      setOutcome(result.status === 'available' ? 'found' : result.status === 'error' ? 'error' : 'latest');
    } catch {
      setOutcome('error');
    } finally {
      setChecking(false);
    }
  }, []);

  const openRelease = useCallback(async () => {
    try {
      await window.zapret?.openReleasePage?.();
    } catch {
      /* the page simply does not open; there is nothing useful to tell the user */
    }
  }, []);

  const hide = useCallback(async () => {
    try {
      const result = await window.zapret?.dismissUpdate?.();
      if (result) setUpdate(result.status === 'available' ? result : NONE);
    } catch {
      /* the banner stays; the user can try again */
    }
    setOutcome(null);
  }, []);

  return { update: available ? update : NONE, checking, outcome, checkError, checkNow, openRelease, hide };
}
