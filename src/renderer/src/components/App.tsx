import { useState } from 'react';
import { useZapretState } from '../hooks/useZapretState';
import { strings } from '../strings';
import { PageHeading } from './PageHeading';
import { PhaseStatus } from './PhaseStatus';
import { PowerButton } from './PowerButton';
import { ProbeDetails } from './ProbeDetails';
import { ServiceList } from './ServiceList';
import { Sidebar } from './Sidebar';
import { TitleBar } from './TitleBar';

export function App() {
  const { state, applyState } = useZapretState();
  const [commandError, setCommandError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [maximized, setMaximized] = useState(false);

  const checking = state.phase === 'checking' || state.phase === 'testing';
  const canCancel = checking || state.phase === 'on' || state.enabled;
  const stopping = state.phase === 'stopping';
  const p = strings.power;
  const action = stopping ? p.stopping : checking ? p.cancelCheck : state.phase === 'on' ? p.turnOff : p.turnOn;

  const togglePower = async () => {
    const api = window.zapret;
    if (pending || stopping || !api?.setEnabled) return;
    setPending(true);
    setCommandError(null);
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
        <Sidebar />
        <main className="main">
          <div className="content">
            <PageHeading />
            <section className={`control-panel ${state.phase}`} aria-labelledby="status-title">
              <PhaseStatus state={state} checking={checking} commandError={commandError} />
              <PowerButton
                action={action}
                pending={pending}
                disabled={pending || stopping}
                onClick={() => void togglePower()}
              />
            </section>
            <ServiceList results={state.results} />
            <ProbeDetails state={state} />
            <footer>
              {strings.appName} <span>·</span> {strings.footer.text}
            </footer>
          </div>
        </main>
      </div>
    </div>
  );
}
