import { Check, ChevronDown } from 'lucide-react';
import type { ZapretState } from '../../../shared/contracts';
import { strings } from '../strings';

/** Collapsible list of individual probe results and the bundled-files check. */
export function ProbeDetails({ state }: { state: ZapretState }) {
  const t = strings.details;
  return (
    <details className="details">
      <summary>
        {t.summary} <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="detail-body">
        {state.results.length ? (
          state.results.map((r, i) => (
            <div className="probe" key={`${r.serviceId}-${r.target}-${r.protocol}-${i}`}>
              <span>
                {r.target} · {r.protocol}
                {r.domainStrategy && ' · ' + r.domainStrategy}
              </span>
              <span>
                {r.ok ? (
                  <>
                    <Check size={14} aria-hidden="true" /> {t.success}
                    {r.latencyMs != null ? ` · ${t.latency(r.latencyMs)}` : ''}
                  </>
                ) : (
                  r.detail || t.failureFallback
                )}
              </span>
            </div>
          ))
        ) : (
          <p>{t.empty}</p>
        )}
        {state.report && <p>{t.bundle(state.report.status === 'ready')}</p>}
      </div>
    </details>
  );
}
