import type { CSSProperties } from 'react';
import type { ProbeResult } from '../../../shared/contracts';
import { strings } from '../strings';

interface ServiceDefinition {
  /** Lower-case fragment matched against `${service} ${target}` of probe results. */
  match: string;
  label: string;
}

const SERVICES: readonly ServiceDefinition[] = [
  { match: 'discord', label: 'Discord' },
  { match: 'youtube', label: 'YouTube' },
];

type ServiceStatus = 'waiting' | 'success' | 'failure';

function statusOf(results: ProbeResult[]): ServiceStatus {
  if (results.length === 0) return 'waiting';
  return results.every((item) => item.ok) ? 'success' : 'failure';
}

const STATUS_TEXT: Record<ServiceStatus, string> = {
  waiting: strings.results.waiting,
  success: strings.results.available,
  failure: strings.results.hasErrors,
};

function ServiceRow({ label, results, index }: { label: string; results: ProbeResult[]; index: number }) {
  const status = statusOf(results);
  const dotClass = status === 'waiting' ? 'service-dot' : `service-dot ${status}`;
  const textClass = status === 'waiting' ? 'service-status' : `service-status ${status}-text`;
  return (
    <div className="service-row" style={{ '--i': index } as CSSProperties}>
      <div className="service-name">
        <span className={dotClass} />
        <span>{label}</span>
      </div>
      <span className={textClass}>{STATUS_TEXT[status]}</span>
    </div>
  );
}

/** "Service availability" section: one row per known service, derived from probe results. */
export function ServiceList({ results }: { results: ProbeResult[] }) {
  const t = strings.results;
  return (
    <section className="results">
      <div className="section-head">
        <div>
          <div className="eyebrow">{t.eyebrow}</div>
          <h2>{t.title}</h2>
        </div>
        <span className="section-caption">{t.caption}</span>
      </div>
      <div className="service-list">
        {SERVICES.map(({ match, label }, index) => (
          <ServiceRow
            key={match}
            label={label}
            index={index}
            results={results.filter((item) => `${item.service} ${item.target}`.toLowerCase().includes(match))}
          />
        ))}
      </div>
      <p className="result-note">{t.note}</p>
    </section>
  );
}
