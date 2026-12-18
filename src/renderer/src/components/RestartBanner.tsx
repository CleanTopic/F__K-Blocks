import { strings } from '../strings';

interface RestartBannerProps {
  busy: boolean;
  error: string | null;
  onRestart: () => void;
  onLater: () => void;
}

/** Offers to restart the strategy selection after settings changed while protection was active. */
export function RestartBanner({ busy, error, onRestart, onLater }: RestartBannerProps) {
  const t = strings.restart;
  return (
    <div className="notice notice-restart" role="status">
      <p>{error ?? t.message}</p>
      <div className="notice-actions">
        <button type="button" className="btn btn-primary" aria-disabled={busy} onClick={onRestart}>
          {busy ? t.pending : t.action}
        </button>
        <button type="button" className="btn" onClick={onLater}>
          {t.later}
        </button>
      </div>
    </div>
  );
}
