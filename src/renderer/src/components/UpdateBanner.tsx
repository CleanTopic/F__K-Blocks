import type { ReleaseInfo } from '../../../shared/contracts';
import { strings } from '../strings';

interface UpdateBannerProps {
  release: ReleaseInfo;
  onOpen: () => void;
  onHide: () => void;
}

/** Quiet notice about a newer release: a link to its page, no installation. */
export function UpdateBanner({ release, onOpen, onHide }: UpdateBannerProps) {
  const t = strings.update;
  return (
    <div className="notice notice-update" role="status">
      <div className="notice-body">
        <p>{t.available(release.version)}</p>
        {release.notes && (
          <details className="notice-notes">
            <summary>{t.notes}</summary>
            <pre>{release.notes}</pre>
          </details>
        )}
      </div>
      <div className="notice-actions">
        <button type="button" className="btn" aria-label={t.openAria(release.version)} onClick={onOpen}>
          {t.open}
        </button>
        <button type="button" className="btn btn-small" aria-label={t.hideAria(release.version)} onClick={onHide}>
          {t.hide}
        </button>
      </div>
    </div>
  );
}
