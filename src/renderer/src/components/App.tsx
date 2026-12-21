import { useCallback, useEffect, useRef, useState } from 'react';
import type { SettingsUpdateResult } from '../../../shared/contracts';
import { defaultSettings } from '../../../shared/settings';
import { serviceVerdict } from '../../../shared/availability';
import { useSettings } from '../hooks/useSettings';
import type { SettingsInput } from '../hooks/useSettings';
import { useUpdates } from '../hooks/useUpdates';
import { useZapretState } from '../hooks/useZapretState';
import { strings } from '../strings';
import { GeneratedStrategySection } from './GeneratedStrategySection';
import { LogSection } from './LogSection';
import { PageHeading } from './PageHeading';
import { PhaseStatus } from './PhaseStatus';
import { PowerButton } from './PowerButton';
import { ProbeDetails } from './ProbeDetails';
import { RestartBanner } from './RestartBanner';
import { SearchPanel } from './SearchPanel';
import { ServiceList } from './ServiceList';
import { ServicesPanel } from './ServicesPanel';
import { Sidebar } from './Sidebar';
import type { View } from './Sidebar';
import { TitleBar } from './TitleBar';
import { UpdateBanner } from './UpdateBanner';
import { UpdateSplash } from './UpdateSplash';
import { UpdatesSection } from './UpdatesSection';
import { VpnPanel } from './VpnPanel';
import { ZapretApps } from './ZapretApps';

/** Shown until the real settings arrive: the built-in services, both checked. */
const DEFAULT_SETTINGS = defaultSettings();

export function App() {
  const { state, applyState } = useZapretState();
  const settingsHandle = useSettings();
  const { settings, save } = settingsHandle;
  const updates = useUpdates();
  const [starting, setStarting] = useState(() => typeof window.zapret?.waitForStartup === 'function');
  const [installing, setInstalling] = useState(false);
  useEffect(() => {
    void window.zapret
      ?.waitForStartup?.()
      .catch(() => undefined)
      .finally(() => setStarting(false));
  }, []);
  const [view, setView] = useState<View>('status');
  const [settingsChanged, setSettingsChanged] = useState(false);
  const [restartBusy, setRestartBusy] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const main = useRef<HTMLElement>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [pendingCommand, setPendingCommand] = useState<'start' | 'stop' | null>(null);
  const pending = pendingCommand !== null;
  const powerRequest = useRef(0);
  const [maximized, setMaximized] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const macPort = state.report?.installation.macProxyPort;
  const canSelectApps =
    !macPort && /Windows/i.test(navigator.userAgent) && typeof window.zapret?.vpn?.listInstalledApps === 'function';
  const byApp =
    state.phase === 'on'
      ? state.strategy === 'Автоподбор для приложений'
      : canSelectApps && !!settings?.zapretApps?.length;
  const browserProxy = state.browserProxy;
  const browserProxyBusy = browserProxy?.phase === 'starting' || browserProxy?.phase === 'stopping';
  const needsYoutubeCheck = state.phase === 'on' && serviceVerdict(state.results, 'youtube') !== 'available';
  const checking = state.phase === 'checking' || state.phase === 'testing' || state.phase === 'generating';
  const canCancel = checking || state.phase === 'on' || state.enabled;
  const stopping = state.phase === 'stopping';
  const p = strings.power;
  const action = stopping ? p.stopping : state.phase === 'on' ? p.turnOff : p.turnOn;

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
    // Starting resolves after the entire search. A cancellation supersedes its pending response.
    if ((pending && !(checking && pendingCommand === 'start')) || stopping || !api?.setEnabled) return;
    const request = ++powerRequest.current;
    setPendingCommand(canCancel ? 'stop' : 'start');
    setCommandError(null);
    setSettingsChanged(false);
    try {
      const next = await api.setEnabled(!canCancel);
      if (request === powerRequest.current) applyState(next);
    } catch (error) {
      if (request === powerRequest.current)
        setCommandError(error instanceof Error ? error.message : strings.errors.actionFailed);
    } finally {
      if (request === powerRequest.current) setPendingCommand(null);
    }
  };

  const toggleBrowserProxy = async (mode: 'system' | 'manual' = 'system') => {
    if (!window.zapret?.setBrowserProxy || state.phase !== 'on' || browserProxyBusy) return;
    try {
      applyState(await window.zapret.setBrowserProxy(browserProxy?.phase !== 'on', mode));
    } catch {
      setCommandError(strings.errors.actionFailed);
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
      {(starting || installing) && <UpdateSplash installing={installing} />}
      <div className="workspace" hidden={starting || installing}>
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
                key={updates.update.version}
                release={updates.update}
                onInstalling={setInstalling}
                onOpen={() => void updates.openRelease()}
                onHide={() => void hideUpdate()}
              />
            )}
            <div key={view} className="screen">
              {view === 'status' ? (
                <>
                  {checking ? (
                    <SearchPanel
                      state={state}
                      error={commandError}
                      cancelling={pendingCommand === 'stop'}
                      onCancel={() => void togglePower()}
                    />
                  ) : (
                    <section className={`control-panel ${state.phase}`} aria-labelledby="status-title">
                      <PhaseStatus state={state} commandError={commandError} />
                      <PowerButton
                        action={action}
                        pending={pending}
                        disabled={pending || stopping}
                        onClick={() => void togglePower()}
                      />
                    </section>
                  )}
                  {macPort && (
                    <section className="mac-proxy" aria-label={strings.mac.ariaLabel}>
                      <div>
                        <strong>{strings.mac.title}</strong>
                        <p>{needsYoutubeCheck ? strings.mac.needsCheck : strings.mac.hint}</p>
                        <p>
                          {strings.mac.manualHint} <strong>SOCKS5 · 127.0.0.1:{macPort}</strong>
                        </p>
                        {browserProxy?.detail && (
                          <p className="mac-proxy-detail" role="status">
                            {browserProxy.detail}
                          </p>
                        )}
                        {browserProxy?.pacUrl && (
                          <input
                            className="mac-pac-url"
                            aria-label="Адрес PAC"
                            readOnly
                            value={browserProxy.pacUrl}
                            onFocus={(event) => event.currentTarget.select()}
                          />
                        )}
                      </div>
                      <aside className="mac-proxy-actions">
                        <button
                          type="button"
                          className="btn"
                          disabled={
                            state.phase !== 'on' ||
                            browserProxyBusy ||
                            pending ||
                            restartBusy ||
                            (needsYoutubeCheck && browserProxy?.phase !== 'on')
                          }
                          onClick={() => void toggleBrowserProxy()}
                        >
                          {browserProxyBusy
                            ? browserProxy?.phase === 'starting'
                              ? strings.mac.connecting
                              : strings.mac.disconnecting
                            : browserProxy?.phase === 'on'
                              ? browserProxy.pacUrl
                                ? 'Закрыть адрес PAC'
                                : strings.mac.disconnect
                              : strings.mac.connect}
                        </button>
                        {browserProxy?.phase !== 'on' && !browserProxyBusy && (
                          <button
                            type="button"
                            className="btn btn-small"
                            disabled={state.phase !== 'on' || needsYoutubeCheck || pending || restartBusy}
                            onClick={() => void toggleBrowserProxy('manual')}
                          >
                            Адрес PAC для браузера
                          </button>
                        )}
                      </aside>
                    </section>
                  )}
                  {canSelectApps && settings && <ZapretApps saved={settings.zapretApps ?? []} save={saveSettings} />}
                  {byApp ? (
                    <p className="section-hint">
                      {state.phase === 'on'
                        ? 'Откройте выбранную программу и начните работу. zapret подбирает стратегию на новых соединениях. Если сайт уже открыт, обновите страницу.'
                        : 'Выбран режим по приложениям. Для возврата к сервисам снимите все отметки и примените изменения.'}
                    </p>
                  ) : (
                    <>
                      <ServiceList results={state.results} settings={settingsHandle.settings ?? DEFAULT_SETTINGS} />
                      <ProbeDetails state={state} />
                    </>
                  )}
                </>
              ) : view === 'vpn' || view === 'sandbox' ? (
                <VpnPanel sandbox={view === 'sandbox'} onRoutesSaved={settingsHandle.reload} />
              ) : settingsHandle.loading ? (
                <p className="loading-note" role="status">
                  {strings.services.loading}
                </p>
              ) : !settings ? (
                <div className="notice notice-error" role="alert">
                  <p>{settingsHandle.error}</p>
                  <button type="button" className="btn" onClick={settingsHandle.reload}>
                    {strings.services.retry}
                  </button>
                </div>
              ) : view === 'services' ? (
                <ServicesPanel settings={settings} save={saveSettings} />
              ) : (
                <div className="services-screen">
                  <UpdatesSection
                    settings={settings}
                    checking={updates.checking}
                    outcome={updates.outcome}
                    checkError={updates.checkError}
                    announced={updates.update.status === 'available' ? updates.update.version : null}
                    onCheck={() => void updates.checkNow()}
                    save={save}
                  />
                  {!macPort && (
                    <GeneratedStrategySection
                      strategy={state.generatedStrategy}
                      settings={settings}
                      busy={resetBusy}
                      error={resetError}
                      onReset={() => void resetGenerated()}
                      save={save}
                    />
                  )}
                  <LogSection />
                </div>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
