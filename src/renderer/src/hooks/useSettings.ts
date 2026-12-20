import { useCallback, useEffect, useRef, useState } from 'react';
import type { SettingsUpdateResult, UserSettings } from '../../../shared/contracts';
import { defaultSettings } from '../../../shared/settings';
import { strings } from '../strings';

/** New settings, or a function that derives them from the latest confirmed ones. */
export type SettingsInput = UserSettings | ((current: UserSettings) => UserSettings);

export interface SettingsHandle {
  /** Latest settings confirmed by the main process; null until they are loaded. */
  settings: UserSettings | null;
  loading: boolean;
  /** Load error (or "API unavailable"); null when everything is fine. */
  error: string | null;
  /** Retries loading after a failure. */
  reload: () => void;
  /**
   * Saves settings through the main process. Calls are serialised, so the result of the last call
   * always wins and a function argument always sees the result of the previous save.
   */
  save: (next: SettingsInput) => Promise<SettingsUpdateResult>;
}

const failure = (message: string): SettingsUpdateResult => ({ ok: false, issues: [{ path: '', message }] });

/**
 * Loads and updates `UserSettings` over `window.zapret`.
 * When the preload API is missing the hook reports an error derived during render instead of throwing.
 */
export function useSettings(): SettingsHandle {
  const api = window.zapret;
  // The preload may fail to expose the API; the declared type cannot express that.
  const available = typeof api?.getSettings === 'function' && typeof api.updateSettings === 'function';
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef<UserSettings | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    if (!available) return;
    let active = true;
    const before = latest.current;
    api
      .getSettings()
      .then((value) => {
        // A save that finished first is newer than the initial load.
        if (!active || latest.current !== before) return;
        latest.current = value;
        setSettings(value);
      })
      .catch(() => {
        if (active && latest.current === before) setLoadError(strings.errors.settingsLoadFailed);
      });
    return () => {
      active = false;
    };
  }, [api, available, attempt]);

  const reload = useCallback(() => {
    setLoadError(null);
    setAttempt((value) => value + 1);
  }, []);

  const save = useCallback((next: SettingsInput): Promise<SettingsUpdateResult> => {
    const run = async (): Promise<SettingsUpdateResult> => {
      const current = window.zapret;
      if (typeof current?.updateSettings !== 'function') return failure(strings.errors.apiUnavailable);
      try {
        const payload = typeof next === 'function' ? next(latest.current ?? defaultSettings()) : next;
        const result = await current.updateSettings(payload);
        if (result.ok) {
          latest.current = result.settings;
          setSettings(result.settings);
        }
        return result;
      } catch {
        return failure(strings.errors.settingsSaveFailed);
      }
    };
    const task = queue.current.then(run, run);
    queue.current = task;
    return task;
  }, []);

  const error = available ? loadError : strings.errors.apiUnavailable;
  return { settings, loading: available && !settings && !loadError, error, reload, save };
}
