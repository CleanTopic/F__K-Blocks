import { useState } from 'react';
import { version } from '../../../../package.json';
import type { SettingsUpdateResult, UserSettings } from '../../../shared/contracts';
import type { SettingsInput } from '../hooks/useSettings';
import type { CheckOutcome } from '../hooks/useUpdates';
import { strings } from '../strings';
import { Switch } from './Switch';

interface UpdatesSectionProps {
  settings: UserSettings;
  checking: boolean;
  outcome: CheckOutcome;
  checkError?: string;
  /** Version announced right now, if any (the banner above shows the link). */
  announced: string | null;
  onCheck: () => void;
  save: (next: SettingsInput) => Promise<SettingsUpdateResult>;
}

/** Settings block "Updates": the on/off switch for the check at start and "Check now". */
export function UpdatesSection({
  settings,
  checking,
  outcome,
  checkError,
  announced,
  onCheck,
  save,
}: UpdatesSectionProps) {
  const t = strings.updates;
  const [saveError, setSaveError] = useState(false);
  const change = async (patch: Partial<UserSettings>) => {
    const result = await save((current) => ({ ...current, ...patch }));
    setSaveError(!result.ok);
  };
  const message =
    outcome === 'latest'
      ? t.upToDate
      : outcome === 'error'
        ? checkError || t.failed
        : outcome === 'found' && announced
          ? t.availableNow(announced)
          : null;
  return (
    <section className="block" aria-labelledby="updates-title">
      <div className="section-head">
        <h2 id="updates-title">{t.title}</h2>
        <span className="svc-meta">
          {strings.appName} {version}
        </span>
      </div>
      <p className="section-hint">{t.hint}</p>
      <div className="updates-controls">
        <Switch
          checked={settings.checkUpdates}
          onChange={(checked) => void change({ checkUpdates: checked })}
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
      {typeof window.zapret?.installUpdate === 'function' && (
        <>
          <Switch
            checked={settings.useGitHubLogin === true}
            onChange={(checked) => void change({ useGitHubLogin: checked })}
            label={t.gitLogin}
            ariaLabel={t.gitLogin}
          />
          <p className="updates-result">{t.gitHint}</p>
        </>
      )}
      {saveError && (
        <p role="alert" className="updates-result is-error">
          {strings.errors.settingsSaveFailed}
        </p>
      )}
    </section>
  );
}
