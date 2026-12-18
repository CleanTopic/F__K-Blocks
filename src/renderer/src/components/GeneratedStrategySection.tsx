import type { GeneratedStrategy } from '../../../shared/contracts';
import { strings } from '../strings';

interface GeneratedStrategySectionProps {
  strategy: GeneratedStrategy | null;
  busy: boolean;
  error: string | null;
  onReset: () => void;
}

/** Settings block "Found strategy": what the automatic search found, and the button that forgets it. */
export function GeneratedStrategySection({ strategy, busy, error, onReset }: GeneratedStrategySectionProps) {
  const t = strings.generated;
  return (
    <section className="block" aria-labelledby="generated-title">
      <div className="section-head">
        <h2 id="generated-title">{t.title}</h2>
      </div>
      <p className="section-hint">{t.hint}</p>
      {strategy ? (
        <>
          <dl className="generated-info">
            <dt>{t.nameLabel}</dt>
            <dd>{strategy.name}</dd>
            <dt>{t.foundLabel}</dt>
            <dd>{t.date(strategy.createdAt)}</dd>
            <dt>{t.versionLabel}</dt>
            <dd>{strategy.zapretVersion}</dd>
            <dt>{t.argsLabel}</dt>
            <dd className="generated-args">{strategy.args.join(' ')}</dd>
          </dl>
          <div className="updates-controls">
            <button
              type="button"
              className="btn"
              aria-disabled={busy}
              aria-label={t.resetAria(strategy.name)}
              onClick={() => !busy && onReset()}
            >
              {busy ? t.resetting : t.reset}
            </button>
            <span className="section-hint">{t.resetHint}</span>
          </div>
          <p className="updates-result is-error" role="status">
            {error}
          </p>
        </>
      ) : (
        <p className="updates-result">{t.none}</p>
      )}
    </section>
  );
}
