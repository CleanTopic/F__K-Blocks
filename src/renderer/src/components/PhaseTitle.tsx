import { useEffect, useState } from 'react';
import type { ZapretPhase } from '../../../shared/contracts';
import { strings } from '../strings';

/** Duration of the leaving animation; must match `--dur-exit` in style.css. */
const EXIT_MS = 150;

/**
 * Phase heading with a cross-fade: the old label fades out and moves up (150 ms, ease-in), the new one
 * fades in from below (CSS `phase-in`). `error` is urgent: it replaces the label immediately and only fades.
 */
export function PhaseTitle({ phase }: { phase: ZapretPhase }) {
  const [shown, setShown] = useState(phase);
  const [leaving, setLeaving] = useState(false);

  // Derived state, adjusted during render (no setState inside an effect).
  if (phase === 'error' && shown !== 'error') {
    setShown(phase);
    setLeaving(false);
  } else if (phase !== shown && !leaving) {
    setLeaving(true);
  } else if (phase === shown && leaving) {
    setLeaving(false);
  }

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => {
      setShown(phase);
      setLeaving(false);
    }, EXIT_MS);
    return () => clearTimeout(timer);
  }, [leaving, phase]);

  const className = ['phase-title', leaving ? 'is-leaving' : '', shown === 'error' ? 'is-fade' : '']
    .filter(Boolean)
    .join(' ');
  // The <h2> live region stays mounted (screen readers announce text changes); only the inner span animates.
  return (
    <h2 id="status-title" role="status" aria-live="polite">
      <span key={shown} className={className}>
        {strings.phase[shown]}
      </span>
    </h2>
  );
}
