import { useEffect, useId, useRef, useState } from 'react';
import type { CustomService, SettingsIssue, SettingsUpdateResult } from '../../../shared/contracts';
import { splitDomainList } from '../../../shared/domains';
import { strings } from '../strings';

export interface ServiceDraft {
  name: string;
  /** Raw domain tokens; the main process normalises and validates them. */
  domains: string[];
  url: string | null;
}

interface FieldErrors {
  name: string[];
  domains: string[];
  url: string[];
  general: string[];
}

/** Distributes validation issues of the service at `index` over the form fields. */
function groupIssues(issues: readonly SettingsIssue[], index: number): FieldErrors {
  const prefix = `services.${index}`;
  const errors: FieldErrors = { name: [], domains: [], url: [], general: [] };
  for (const { path, message } of issues) {
    if (path === `${prefix}.name`) errors.name.push(message);
    else if (path === `${prefix}.domains` || path.startsWith(`${prefix}.domains.`)) errors.domains.push(message);
    else if (path === `${prefix}.url`) errors.url.push(message);
    else errors.general.push(message);
  }
  return errors;
}

interface ServiceEditorProps {
  /** The service being edited; undefined when a new one is added. */
  service?: CustomService;
  /** Position the service has (or will have) in the saved list; used to map issue paths. */
  index: number;
  onSubmit: (draft: ServiceDraft) => Promise<SettingsUpdateResult>;
  /** Called after a successful save (`saved`) or on cancel. */
  onClose: (saved: boolean) => void;
}

function FieldError({ id, messages }: { id: string; messages: string[] }) {
  if (!messages.length) return null;
  return (
    <div id={id} className="field-error" role="alert">
      {messages.map((message) => (
        <p key={message}>{message}</p>
      ))}
    </div>
  );
}

/** Form for adding or editing a custom service. Validation messages come from the main process. */
export function ServiceEditor({ service, index, onSubmit, onClose }: ServiceEditorProps) {
  const t = strings.editor;
  const uid = useId();
  const ids = {
    name: `${uid}-name`,
    domains: `${uid}-domains`,
    url: `${uid}-url`,
    title: `${uid}-title`,
  };
  const [name, setName] = useState(service?.name ?? '');
  const [domainsText, setDomainsText] = useState(service?.domains.join('\n') ?? '');
  const [url, setUrl] = useState(service?.url ?? '');
  const [errors, setErrors] = useState<FieldErrors | null>(null);
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => nameInput.current?.focus(), []);

  // After a failed save the focus goes to the first field with an error.
  useEffect(() => {
    if (!errors) return;
    const target = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    target?.focus();
  }, [errors]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const result = await onSubmit({ name, domains: splitDomainList(domainsText), url: url.trim() || null });
    setSaving(false);
    if (result.ok) onClose(true);
    else setErrors(groupIssues(result.issues, index));
  };

  const domainCount = splitDomainList(domainsText).length;
  const invalid = (messages: string[] | undefined) => (messages?.length ? true : undefined);
  const describedBy = (field: 'name' | 'domains' | 'url', hint?: string) =>
    [hint, errors?.[field].length ? `${ids[field]}-error` : undefined].filter(Boolean).join(' ') || undefined;

  return (
    <form ref={form} className="editor" noValidate aria-labelledby={ids.title} onSubmit={(e) => void submit(e)}>
      <h3 id={ids.title}>{service ? t.editTitle(service.name) : t.addTitle}</h3>

      <div className="field">
        <label htmlFor={ids.name}>{t.name}</label>
        <input
          ref={nameInput}
          id={ids.name}
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={name}
          placeholder={t.namePlaceholder}
          aria-invalid={invalid(errors?.name)}
          aria-describedby={describedBy('name')}
          onChange={(e) => setName(e.target.value)}
        />
        <FieldError id={`${ids.name}-error`} messages={errors?.name ?? []} />
      </div>

      <div className="field">
        <label htmlFor={ids.domains}>{t.domains}</label>
        <textarea
          id={ids.domains}
          rows={4}
          autoComplete="off"
          spellCheck={false}
          value={domainsText}
          placeholder={t.domainsPlaceholder}
          aria-invalid={invalid(errors?.domains)}
          aria-describedby={describedBy('domains', `${ids.domains}-hint`)}
          onChange={(e) => setDomainsText(e.target.value)}
        />
        <p id={`${ids.domains}-hint`} className="field-hint">
          {t.domainsHint} <span className="field-count">{t.domainsCount(domainCount)}</span>
        </p>
        <FieldError id={`${ids.domains}-error`} messages={errors?.domains ?? []} />
      </div>

      <div className="field">
        <label htmlFor={ids.url}>{t.url}</label>
        <input
          id={ids.url}
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={url}
          placeholder={t.urlPlaceholder}
          aria-invalid={invalid(errors?.url)}
          aria-describedby={describedBy('url', `${ids.url}-hint`)}
          onChange={(e) => setUrl(e.target.value)}
        />
        <p id={`${ids.url}-hint`} className="field-hint">
          {t.urlHint}
        </p>
        <FieldError id={`${ids.url}-error`} messages={errors?.url ?? []} />
      </div>

      {errors && errors.general.length > 0 && (
        <div className="form-errors" role="alert">
          <strong>{t.generalErrors}</strong>
          {errors.general.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}

      <div className="editor-actions">
        <button type="submit" className="btn btn-primary" aria-disabled={saving}>
          {saving ? t.saving : service ? t.submitSave : t.submitAdd}
        </button>
        <button type="button" className="btn" onClick={() => onClose(false)}>
          {t.cancel}
        </button>
      </div>
    </form>
  );
}
