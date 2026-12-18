import type { SettingsUpdateResult, UserSettings } from '../../../shared/contracts';
import type { SettingsInput } from '../hooks/useSettings';
import type { CheckOutcome } from '../hooks/useUpdates';
import { strings } from '../strings';
import { Switch } from './Switch';

interface UpdatesSectionProps {
  settings: UserSettings;
  checking: boolean;
  outcome: CheckOutcome;
  /** Version announced right now, if any (the banner above shows the link). */
  announced: string | null;
  onCheck: () => void;
  save: (next: SettingsInput) => Promise<SettingsUpdateResult>;
}

/** Settings block "Updates": the on/off switch for the check at start and "Check now". */
export function UpdatesSection({ settings, checking, outcome, announced, onCheck, save }: UpdatesSectionProps) {
  const t = strings.updates;
  const message =
    outcome === 'latest'
      ? t.upToDate
      : outcome === 'error'
        ? t.failed
        : outcome === 'found' && announced
          ? t.availableNow(announced)
          : null;
  return (
    <section className="block" aria-labelledby="updates-title">
      <div className="section-head">
        <h2 id="updates-title">{t.title}</h2>
      </div>
      <p className="section-hint">{t.hint}</p>
      <div className="updates-controls">
        <Switch
          checked={settings.checkUpdates}
          onChange={(checked) => void save((current) => ({ ...current, checkUpdates: checked }))}
          label={t.switchLabel}
          ariaLabel={t.switchAria}
        />
        <button type="button" className="btn" aria-disabled={checking} onClick={() => !checking && onCheck()}>
          {checking ? t.checking : t.checkNow}
        </button>
      </div>
      <p className={`updates-result${outcome === 'error' ? ' is-error' : ''}`} role="status">
        {message}
      </p>
    </section>
  );
}
