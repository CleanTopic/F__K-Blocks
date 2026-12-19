import type { ZapretState } from '../../../shared/contracts';
import { strings } from '../strings';
import { PhaseTitle } from './PhaseTitle';
import { StrategyProgress } from './StrategyProgress';

interface PhaseStatusProps {
  state: ZapretState;
  /** Error of the last user command; shown instead of the state detail. */
  commandError: string | null;
}

/** Left half of the control panel: phase title, explanation, progress and the current strategy. */
export function PhaseStatus({ state, commandError }: PhaseStatusProps) {
  const t = strings.panel;
  const fallback = state.phase === 'off' ? t.hintOff : t.hintWaiting;
  // The name is the strategy found for this computer, or (while searching) a candidate of the automatic search.
  const auto =
    state.phase === 'generating' || (!!state.generatedStrategy && state.strategy === state.generatedStrategy.name);
  const tag = !auto
    ? null
    : state.phase === 'on'
      ? t.autoOn
      : state.phase === 'generating'
        ? t.autoSearching
        : t.autoSaved;
  return (
    <div className="control-copy">
      <PhaseTitle phase={state.phase} />
      <p>{commandError || state.detail || fallback}</p>
      {state.progress && (
        <StrategyProgress
          progress={state.progress}
          caption={state.phase === 'generating' ? strings.progress.autoCaption : strings.progress.caption}
        />
      )}
      {state.strategy && (
        <div className="strategy">
          <span>{t.strategyLabel}</span>
          <strong>{state.strategy}</strong>
          {tag && <span className="strategy-tag">{tag}</span>}
        </div>
      )}
    </div>
  );
}
