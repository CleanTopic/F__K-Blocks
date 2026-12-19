import { useState } from 'react';
import { strings } from '../strings';

/** Settings block "Journal": copies the journal of the selection (every candidate, every probe) to send with a bug report. */
export function LogSection() {
  const t = strings.log;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const copy = async () => {
    const api = window.zapret;
    if (busy) return;
    if (!api?.copyLog) {
      setFailed(true);
      setMessage(strings.errors.apiUnavailable);
      return;
    }
    setBusy(true);
    try {
      const { lines, file } = await api.copyLog();
      setFailed(false);
      setMessage(t.copied(lines, file));
    } catch {
      setFailed(true);
      setMessage(t.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="block" aria-labelledby="log-title">
      <div className="section-head">
        <h2 id="log-title">{t.title}</h2>
      </div>
      <p className="section-hint">{t.hint}</p>
      <div className="updates-controls">
        <button type="button" className="btn" aria-disabled={busy} onClick={() => void copy()}>
          {busy ? t.copying : t.copy}
        </button>
      </div>
      <p className={`updates-result${failed ? ' is-error' : ''}`} role="status">
        {message}
      </p>
    </section>
  );
}
