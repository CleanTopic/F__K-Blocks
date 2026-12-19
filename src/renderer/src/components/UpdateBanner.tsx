import { useState } from 'react';
import type { ReleaseInfo } from '../../../shared/contracts';
import { strings } from '../strings';

interface UpdateBannerProps {
  release: ReleaseInfo;
  onOpen: () => void;
  onHide: () => void;
}

export function UpdateBanner({ release, onOpen, onHide }: UpdateBannerProps) {
  const t = strings.update;
  const [installing, setInstalling] = useState(false);
  const [failed, setFailed] = useState(false);
  const install = window.zapret?.installUpdate;
  const start = async () => {
    if (!install || installing) return;
    setInstalling(true);
    setFailed(false);
    try {
      if (await install()) return;
    } catch {
      // The release link stays available if IPC fails.
    }
    setInstalling(false);
    setFailed(true);
  };
  return (
    <div className="notice notice-update" role="status">
      <div className="notice-body">
        <p>{t.available(release.version)}</p>
        {install && <p className="updates-result">{t.installHint}</p>}
        {failed && (
          <p className="updates-result is-error" role="alert">
            {t.installError}
          </p>
        )}
        {release.notes && (
          <details className="notice-notes">
            <summary>{t.notes}</summary>
            <pre>{release.notes}</pre>
          </details>
        )}
      </div>
      <div className="notice-actions">
        {install && (
          <button type="button" className="btn btn-primary" disabled={installing} onClick={() => void start()}>
            {installing ? t.installing : t.install}
          </button>
        )}
        <button type="button" className="btn" aria-label={t.openAria(release.version)} onClick={onOpen}>
          {t.open}
        </button>
        <button
          type="button"
          className="btn btn-small"
          disabled={installing}
          aria-label={t.hideAria(release.version)}
          onClick={onHide}
        >
          {t.hide}
        </button>
      </div>
    </div>
  );
}
