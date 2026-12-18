import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { BUILTIN_SERVICES, MAX_CUSTOM_SERVICES } from '../../../shared/config';
import type { BuiltinServiceId, CustomService, SettingsUpdateResult, UserSettings } from '../../../shared/contracts';
import type { SettingsInput } from '../hooks/useSettings';
import { strings } from '../strings';
import { ExclusionsEditor } from './ExclusionsEditor';
import { ServiceEditor } from './ServiceEditor';
import type { ServiceDraft } from './ServiceEditor';
import { Switch } from './Switch';

const CHIP_LIMIT = 6;

interface ServicesPanelProps {
  settings: UserSettings | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
  save: (next: SettingsInput) => Promise<SettingsUpdateResult>;
  /** Extra blocks rendered after the exclusions (the update settings), given the loaded settings. */
  renderExtra?: (settings: UserSettings) => ReactNode;
}

function DomainChips({ name, domains }: { name: string; domains: readonly string[] }) {
  const t = strings.services;
  const shown = domains.slice(0, CHIP_LIMIT);
  const rest = domains.slice(CHIP_LIMIT);
  return (
    <ul className="chips" aria-label={t.domainsLabel(name)}>
      {shown.map((domain) => (
        <li key={domain} className="chip">
          {domain}
        </li>
      ))}
      {rest.length > 0 && (
        <li
          className="chip chip-more"
          aria-label={t.moreDomainsAria(rest.length, rest.join(', '))}
          title={rest.join(', ')}
        >
          {t.moreDomains(rest.length)}
        </li>
      )}
    </ul>
  );
}

/** Screen "Services and exclusions": every action is saved immediately; only the form keeps a draft. */
export function ServicesPanel({ settings, loading, error, onReload, save, renderExtra }: ServicesPanelProps) {
  const t = strings.services;
  /** null: no form; 'new': add form; otherwise the id of the edited service. */
  const [editing, setEditing] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  // A new object per request, so the effect also runs when the same selector is requested twice.
  const [focusRequest, setFocusRequest] = useState<{ selector: string } | null>(null);

  // Focus is restored after the DOM changed (a removed row or a closed form loses it).
  useEffect(() => {
    if (focusRequest) document.querySelector<HTMLElement>(focusRequest.selector)?.focus();
  }, [focusRequest]);

  if (loading) {
    return (
      <p className="loading-note" role="status">
        {t.loading}
      </p>
    );
  }
  if (!settings) {
    return (
      <div className="notice notice-error" role="alert">
        <p>{error}</p>
        <button type="button" className="btn" onClick={onReload}>
          {t.retry}
        </button>
      </div>
    );
  }

  const noneEnabled =
    !settings.builtin.discord && !settings.builtin.youtube && settings.services.every((s) => !s.enabled);
  const limitReached = settings.services.length >= MAX_CUSTOM_SERVICES;

  /** Saves and reports failures above the list; the form reports its own errors next to its fields. */
  const run = async (next: SettingsInput, focusAfter?: string) => {
    setRowError(null);
    const result = await save(next);
    if (!result.ok) setRowError(result.issues.map((issue) => issue.message).join(' '));
    else if (focusAfter) setFocusRequest({ selector: focusAfter });
    return result;
  };

  const toggleBuiltin = (id: BuiltinServiceId, enabled: boolean) =>
    void run((current) => ({ ...current, builtin: { ...current.builtin, [id]: enabled } }));
  const toggleCustom = (id: string, enabled: boolean) =>
    void run((current) => ({
      ...current,
      services: current.services.map((service) => (service.id === id ? { ...service, enabled } : service)),
    }));
  const removeService = (id: string) =>
    void run(
      (current) => ({ ...current, services: current.services.filter((service) => service.id !== id) }),
      '#services-title',
    );

  const submitDraft = (draft: ServiceDraft, id: string | null) => {
    setRowError(null);
    return save((current) => {
      if (id === null) {
        // The id is assigned by the main process.
        const created: CustomService = {
          id: '',
          name: draft.name,
          domains: draft.domains,
          url: draft.url,
          enabled: true,
        };
        return { ...current, services: [...current.services, created] };
      }
      return {
        ...current,
        services: current.services.map((service) => (service.id === id ? { ...service, ...draft } : service)),
      };
    });
  };

  const closeEditor = (id: string | null) => {
    setFocusRequest({ selector: id === null ? '#add-service' : `[data-edit-id="${id}"]` });
    setEditing(null);
  };

  const builtinRows = BUILTIN_SERVICES.map((service, index) => (
    <li key={service.id} className="svc-row" style={{ '--i': index } as CSSProperties}>
      <div className="svc-main">
        <div className="svc-title">
          <strong>{service.name}</strong>
          <span className="svc-meta">{t.builtinMeta}</span>
        </div>
        <DomainChips name={service.name} domains={service.domains} />
      </div>
      <div className="svc-controls">
        <Switch
          checked={settings.builtin[service.id]}
          onChange={(checked) => toggleBuiltin(service.id, checked)}
          label={t.switchLabel}
          ariaLabel={t.switchAria(service.name)}
        />
      </div>
    </li>
  ));

  const customRows = settings.services.map((service, index) =>
    editing === service.id ? (
      <li key={service.id} className="svc-row svc-row-editing">
        <ServiceEditor
          service={service}
          index={index}
          onSubmit={(draft) => submitDraft(draft, service.id)}
          onClose={() => closeEditor(service.id)}
        />
      </li>
    ) : (
      <li key={service.id} className="svc-row" style={{ '--i': index + BUILTIN_SERVICES.length } as CSSProperties}>
        <div className="svc-main">
          <div className="svc-title">
            <strong>{service.name}</strong>
          </div>
          <DomainChips name={service.name} domains={service.domains} />
          {service.url && (
            <p className="svc-url">
              {t.probeUrl}: <span>{service.url}</span>
            </p>
          )}
        </div>
        <div className="svc-controls">
          <Switch
            checked={service.enabled}
            onChange={(checked) => toggleCustom(service.id, checked)}
            label={t.switchLabel}
            ariaLabel={t.switchAria(service.name)}
          />
          <div className="svc-actions">
            <button
              type="button"
              className="btn btn-small"
              data-edit-id={service.id}
              aria-label={t.editAria(service.name)}
              onClick={() => setEditing(service.id)}
            >
              {t.edit}
            </button>
            <button
              type="button"
              className="btn btn-small btn-danger"
              aria-label={t.removeAria(service.name)}
              onClick={() => removeService(service.id)}
            >
              {t.remove}
            </button>
          </div>
        </div>
      </li>
    ),
  );

  return (
    <div className="services-screen">
      {noneEnabled && (
        <div className="notice notice-warning" role="status">
          <p>{t.noneEnabled}</p>
        </div>
      )}

      <section className="block" aria-labelledby="services-title">
        <div className="section-head">
          <h2 id="services-title" tabIndex={-1}>
            {t.title}
          </h2>
          <button
            type="button"
            id="add-service"
            className="btn"
            disabled={limitReached || editing !== null}
            title={limitReached ? t.limitReached : undefined}
            onClick={() => setEditing('new')}
          >
            <Plus size={16} aria-hidden="true" /> {t.add}
          </button>
        </div>
        <p className="section-hint">{t.hint}</p>
        {rowError && (
          <div className="form-errors" role="alert">
            <p>{rowError}</p>
          </div>
        )}
        <ul className="svc-list" aria-label={t.listLabel}>
          {builtinRows}
          {customRows}
          {editing === 'new' && (
            <li className="svc-row svc-row-editing">
              <ServiceEditor
                index={settings.services.length}
                onSubmit={(draft) => submitDraft(draft, null)}
                onClose={() => closeEditor(null)}
              />
            </li>
          )}
        </ul>
      </section>

      <section className="block" aria-labelledby="exclusions-title">
        <div className="section-head">
          <h2 id="exclusions-title">{strings.exclusions.title}</h2>
        </div>
        <p className="section-hint">{strings.exclusions.hint}</p>
        <ExclusionsEditor
          exclusions={settings.exclusions}
          onAdd={(domains) => save((current) => ({ ...current, exclusions: [...current.exclusions, ...domains] }))}
          onRemove={(domain) =>
            save((current) => ({ ...current, exclusions: current.exclusions.filter((item) => item !== domain) }))
          }
        />
      </section>

      {renderExtra?.(settings)}
    </div>
  );
}
