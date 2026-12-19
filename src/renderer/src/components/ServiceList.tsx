import type { CSSProperties } from 'react';
import { BUILTIN_SERVICES } from '../../../shared/config';
import { serviceVerdict } from '../../../shared/availability';
import type { ServiceVerdict } from '../../../shared/availability';
import type { ProbeResult, UserSettings } from '../../../shared/contracts';
import { strings } from '../strings';

type RowStatus = ServiceVerdict | 'disabled';

interface ServiceEntry {
  id: string;
  name: string;
  enabled: boolean;
}

/** Built-in services first, then the user's own, in settings order. */
const entriesOf = (settings: UserSettings): ServiceEntry[] => [
  ...BUILTIN_SERVICES.map(({ id, name }) => ({ id, name, enabled: settings.builtin[id] })),
  ...settings.services.map(({ id, name, enabled }) => ({ id, name, enabled })),
];

const STATUS_TEXT: Record<RowStatus, string> = {
  waiting: strings.results.waiting,
  available: strings.results.available,
  unavailable: strings.results.hasErrors,
  disabled: strings.results.notChecked,
};

const DOT_CLASS: Record<RowStatus, string> = {
  waiting: 'service-dot',
  available: 'service-dot success',
  unavailable: 'service-dot failure',
  disabled: 'service-dot muted',
};

const TEXT_CLASS: Record<RowStatus, string> = {
  waiting: 'service-status',
  available: 'service-status success-text',
  unavailable: 'service-status failure-text',
  disabled: 'service-status muted-text',
};

function ServiceRow({ entry, results, index }: { entry: ServiceEntry; results: ProbeResult[]; index: number }) {
  const status: RowStatus = entry.enabled ? serviceVerdict(results, entry.id) : 'disabled';
  const isWeb = results.some(
    (result) => result.serviceId === entry.id && result.decisive && ['HTTP', 'HTTPS'].includes(result.protocol),
  );
  const profiles = [
    ...new Set(
      results.filter((r) => r.serviceId === entry.id && r.ok && r.domainStrategy).map((r) => r.domainStrategy),
    ),
  ];
  const statusText =
    status === 'available' && isWeb && !profiles.length ? strings.mac.webAvailable : STATUS_TEXT[status];
  return (
    <li className="service-row" style={{ '--i': index } as CSSProperties}>
      <div className="service-name">
        <span className={DOT_CLASS[status]} aria-hidden="true" />
        <span>
          {entry.name}
          {profiles.length > 0 && <small className="svc-meta"> · {profiles.join(', ')}</small>}
        </span>
      </div>
      <span className={TEXT_CLASS[status]}>{statusText}</span>
    </li>
  );
}

interface ServiceListProps {
  results: ProbeResult[];
  settings: UserSettings;
}

/** "Service availability" section: one row per configured service, derived from probe results. */
export function ServiceList({ results, settings }: ServiceListProps) {
  const t = strings.results;
  return (
    <section className="results" aria-labelledby="results-title">
      <div className="section-head">
        <h2 id="results-title">{t.title}</h2>
      </div>
      <ul className="service-list">
        {entriesOf(settings).map((entry, index) => (
          <ServiceRow key={entry.id} entry={entry} index={index} results={results} />
        ))}
      </ul>
    </section>
  );
}
