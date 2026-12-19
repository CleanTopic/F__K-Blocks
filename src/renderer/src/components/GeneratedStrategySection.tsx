import type { GeneratedStrategy, SettingsUpdateResult, UserSettings } from '../../../shared/contracts';
import type { SettingsInput } from '../hooks/useSettings';
import { strings } from '../strings';
import { Switch } from './Switch';

interface GeneratedStrategySectionProps {
  strategy: GeneratedStrategy | null;
  settings: UserSettings;
  busy: boolean;
  error: string | null;
  onReset: () => void;
  save: (next: SettingsInput) => Promise<SettingsUpdateResult>;
}

/**
 * Settings block "Found strategy": the thoroughness of the automatic search (quick or full), what the search
 * found, and the button that forgets it. The mode applies to the next search, so saving it needs no restart.
 */
export function GeneratedStrategySection({
  strategy,
  settings,
  busy,
  error,
  onReset,
  save,
}: GeneratedStrategySectionProps) {
  const t = strings.generated;
  return (
    <section className="block" aria-labelledby="generated-title">
      <div className="section-head">
        <h2 id="generated-title">{t.title}</h2>
      </div>
      <p className="section-hint">{t.hint}</p>
      <div className="updates-controls">
        <Switch
          checked={settings.autoSearch === 'full'}
          onChange={(checked) => void save((current) => ({ ...current, autoSearch: checked ? 'full' : 'fast' }))}
          label={t.fullLabel}
          ariaLabel={t.fullAria}
        />
        <span className="section-hint">{t.fullHint}</span>
      </div>
      {strategy ? (
        <>
          <dl className="generated-info">
            <dt>{t.nameLabel}</dt>
            <dd>{strategy.name}</dd>
            <dt>{t.foundLabel}</dt>
            <dd>{t.date(strategy.createdAt)}</dd>
            {strategy.lastSuccessAt ? (
              <>
                <dt>{t.lastSuccessLabel}</dt>
                <dd>{t.dateTime(strategy.lastSuccessAt)}</dd>
              </>
            ) : null}
            <dt>{t.versionLabel}</dt>
            <dd>{strategy.zapretVersion}</dd>
            <dt>{t.argsLabel}</dt>
            <dd className="generated-args">{strategy.args.join(' ')}</dd>
            {strategy.httpArgs?.length ? (
              <>
                <dt>{t.httpArgsLabel}</dt>
                <dd className="generated-args">{strategy.httpArgs.join(' ')}</dd>
              </>
            ) : null}
            {strategy.quicArgs?.length ? (
              <>
                <dt>{t.quicArgsLabel}</dt>
                <dd className="generated-args">{strategy.quicArgs.join(' ')}</dd>
              </>
            ) : null}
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
