import { useCallback, useEffect, useRef, useState } from 'react';
import type { SettingsUpdateResult } from '../../../shared/contracts';
import { defaultSettings } from '../../../shared/settings';
import { useSettings } from '../hooks/useSettings';
import type { SettingsInput } from '../hooks/useSettings';
import { useUpdates } from '../hooks/useUpdates';
import { useZapretState } from '../hooks/useZapretState';
import { strings } from '../strings';
import { GeneratedStrategySection } from './GeneratedStrategySection';
import { PageHeading } from './PageHeading';
import { PhaseStatus } from './PhaseStatus';
import { PowerButton } from './PowerButton';
import { ProbeDetails } from './ProbeDetails';
import { RestartBanner } from './RestartBanner';
import { ServiceList } from './ServiceList';
import { ServicesPanel } from './ServicesPanel';
import { Sidebar } from './Sidebar';
import type { View } from './Sidebar';
import { TitleBar } from './TitleBar';
import { UpdateBanner } from './UpdateBanner';
import { UpdatesSection } from './UpdatesSection';

/** Shown until the real settings arrive: the built-in services, both checked. */
const DEFAULT_SETTINGS = defaultSettings();

export function App() {
  const { state, applyState } = useZapretState();
  const settingsHandle = useSettings();
  const { save } = settingsHandle;
  const updates = useUpdates();
  const [view, setView] = useState<View>('status');
  const [settingsChanged, setSettingsChanged] = useState(false);
  const [restartBusy, setRestartBusy] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const main = useRef<HTMLElement>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const checking = state.phase === 'checking' || state.phase === 'testing' || state.phase === 'generating';
  const canCancel = checking || state.phase === 'on' || state.enabled;
  const stopping = state.phase === 'stopping';
  const p = strings.power;
  const action = stopping ? p.stopping : checking ? p.cancelCheck : state.phase === 'on' ? p.turnOff : p.turnOn;

  const protectionActive = state.phase === 'on' || checking;
  // The restart offer only makes sense while protection runs; drop it otherwise (derived state).
  if (settingsChanged && !protectionActive) setSettingsChanged(false);

  const section = strings.titleBar.sections[view];
  useEffect(() => {
    document.title = strings.documentTitle(section);
  }, [section]);

  const saveSettings = useCallback(
    async (next: SettingsInput): Promise<SettingsUpdateResult> => {
      const result = await save(next);
      if (result.ok) setSettingsChanged(true);
      return result;
    },
    [save],
  );

  const navigate = (next: View) => {
    setView(next);
    window.scrollTo(0, 0);
  };

  const restartSelection = async () => {
    const api = window.zapret;
    if (restartBusy) return;
    if (!api?.restartSelection) {
      setRestartError(strings.errors.apiUnavailable);
      return;
    }
    setRestartBusy(true);
    setRestartError(null);
    try {
      applyState(await api.restartSelection());
      setSettingsChanged(false);
      main.current?.focus();
    } catch {
      setRestartError(strings.errors.restartFailed);
    } finally {
      setRestartBusy(false);
    }
  };

  const dismissRestart = () => {
    setSettingsChanged(false);
    setRestartError(null);
    main.current?.focus();
  };

  const resetGenerated = async () => {
    const api = window.zapret;
    if (resetBusy) return;
    if (!api?.resetGeneratedStrategy) {
      setResetError(strings.errors.apiUnavailable);
      return;
    }
    setResetBusy(true);
    setResetError(null);
    try {
      applyState(await api.resetGeneratedStrategy());
    } catch {
      setResetError(strings.generated.failed);
    } finally {
      setResetBusy(false);
    }
  };

  const hideUpdate = async () => {
    await updates.hide();
    main.current?.focus();
  };

  const togglePower = async () => {
    const api = window.zapret;
    if (pending || stopping || !api?.setEnabled) return;
    setPending(true);
    setCommandError(null);
    setSettingsChanged(false);
    try {
      applyState(await api.setEnabled(!canCancel));
    } catch (error) {
      setCommandError(error instanceof Error ? error.message : strings.errors.actionFailed);
    } finally {
      setPending(false);
    }
  };

  const windowCommand = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch {
      setCommandError(strings.errors.windowActionFailed);
    }
  };

  return (
    <div className="app-shell">
      <TitleBar
        maximized={maximized}
        onMinimize={() => void windowCommand(() => window.zapret.minimize())}
        onToggleMaximize={() => void windowCommand(async () => setMaximized(await window.zapret.toggleMaximize()))}
        onClose={() => void windowCommand(() => window.zapret.close())}
      />
      <div className="workspace">
        <Sidebar view={view} onNavigate={navigate} />
        <main className="main" ref={main} tabIndex={-1}>
          <div className="content">
            <PageHeading view={view} />
            {settingsChanged && protectionActive && (
              <RestartBanner
                busy={restartBusy}
                error={restartError}
                onRestart={() => void restartSelection()}
                onLater={dismissRestart}
              />
            )}
            {updates.update.status === 'available' && (
              <UpdateBanner
                release={updates.update}
                onOpen={() => void updates.openRelease()}
                onHide={() => void hideUpdate()}
              />
            )}
            {view === 'status' ? (
              <>
                <section className={`control-panel ${state.phase}`} aria-labelledby="status-title">
                  <PhaseStatus state={state} commandError={commandError} />
                  <PowerButton
                    action={action}
                    pending={pending}
                    disabled={pending || stopping}
                    onClick={() => void togglePower()}
                  />
                </section>
                <ServiceList results={state.results} settings={settingsHandle.settings ?? DEFAULT_SETTINGS} />
                <ProbeDetails state={state} />
              </>
            ) : (
              <ServicesPanel
                settings={settingsHandle.settings}
                loading={settingsHandle.loading}
                error={settingsHandle.error}
                onReload={settingsHandle.reload}
                save={saveSettings}
                renderExtra={(loaded) => (
                  <>
                    <GeneratedStrategySection
                      strategy={state.generatedStrategy}
                      busy={resetBusy}
                      error={resetError}
                      onReset={() => void resetGenerated()}
                    />
                    <UpdatesSection
                      settings={loaded}
                      checking={updates.checking}
                      outcome={updates.outcome}
                      announced={updates.update.status === 'available' ? updates.update.version : null}
                      onCheck={() => void updates.checkNow()}
                      save={settingsHandle.save}
                    />
                  </>
                )}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
