import { useCallback, useEffect, useState } from 'react';
import type { VpnResult, VpnState } from '../../../shared/contracts';
import { strings } from '../strings';

export interface VpnHandle {
  state: VpnState | null;
  loading: boolean;
  /** Load error; null when everything is fine. */
  error: string | null;
  reload: () => void;
  /** Runs a command; the state of a successful result replaces the current one. Returns the error message, if any. */
  run: (command: (api: NonNullable<Window['zapret']>['vpn']) => Promise<VpnResult>) => Promise<string | null>;
}

/** Loads the VPN state over `window.zapret.vpn` when the screen opens and follows pushed updates. */
export function useVpn(): VpnHandle {
  const api = window.zapret?.vpn;
  const available = typeof api?.getState === 'function';
  const [state, setState] = useState<VpnState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!available) return;
    let active = true;
    api
      .getState()
      .then((value) => {
        if (active) setState((current) => current ?? value);
      })
      .catch(() => {
        if (active) setLoadError(strings.vpn.loading);
      });
    const off = typeof api.onState === 'function' ? api.onState((next) => active && setState(next)) : undefined;
    return () => {
      active = false;
      off?.();
    };
  }, [api, available, attempt]);

  const reload = useCallback(() => {
    setLoadError(null);
    setAttempt((value) => value + 1);
  }, []);

  const run = useCallback<VpnHandle['run']>(async (command) => {
    const current = window.zapret?.vpn;
    if (!current) return strings.errors.apiUnavailable;
    try {
      const result = await command(current);
      if (result.ok) {
        setState(result.state);
        return null;
      }
      return result.message;
    } catch {
      return strings.errors.actionFailed;
    }
  }, []);

  return {
    state,
    loading: available && !state && !loadError,
    error: available ? (loadError ? strings.errors.stateFailed : null) : strings.errors.apiUnavailable,
    reload,
    run,
  };
}
