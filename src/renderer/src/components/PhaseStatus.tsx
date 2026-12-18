import type { ZapretState } from '../../../shared/contracts';
import { strings } from '../strings';
import { StrategyProgress } from './StrategyProgress';

interface PhaseStatusProps {
  state: ZapretState;
  /** True while the app is checking files or testing strategies. */
  checking: boolean;
  /** Error of the last user command; shown instead of the state detail. */
  commandError: string | null;
}

/** Left half of the control panel: phase title, explanation, progress and the current strategy. */
export function PhaseStatus({ state, checking, commandError }: PhaseStatusProps) {
  const t = strings.panel;
  const fallback = state.phase === 'off' ? t.hintOff : t.hintWaiting;
  return (
    <div className="control-copy">
      <div className="overline">
        <span className="status-dot" /> {checking ? t.overlineAuto : t.overlineProtection}
      </div>
      <h2 id="status-title" role="status" aria-live="polite">
        {strings.phase[state.phase]}
      </h2>
      <p>{commandError || state.detail || fallback}</p>
      {state.progress && <StrategyProgress progress={state.progress} />}
      <div className="strategy">
        <span>{t.strategyLabel}</span>
        <strong>{state.strategy || t.strategyUnknown}</strong>
      </div>
    </div>
  );
}
