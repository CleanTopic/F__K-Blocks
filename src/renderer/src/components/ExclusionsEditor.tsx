import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { SettingsIssue, SettingsUpdateResult } from '../../../shared/contracts';
import { splitDomainList } from '../../../shared/domains';
import { strings } from '../strings';

interface ExclusionsEditorProps {
  exclusions: readonly string[];
  /** Appends raw domain tokens to the saved list. */
  onAdd: (domains: string[]) => Promise<SettingsUpdateResult>;
  onRemove: (domain: string) => Promise<SettingsUpdateResult>;
}

/** "Exclusions" section: domains that are never bypassed (chips with a remove button plus an input). */
export function ExclusionsEditor({ exclusions, onAdd, onRemove }: ExclusionsEditorProps) {
  const t = strings.exclusions;
  const uid = useId();
  const [text, setText] = useState('');
  const [issues, setIssues] = useState<SettingsIssue[] | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Focus returns to the input after a removal (the chip is gone) and after a failed add.
  const [focusRequest, setFocusRequest] = useState<object | null>(null);
  useEffect(() => {
    if (focusRequest) input.current?.focus();
  }, [focusRequest]);

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    const tokens = splitDomainList(text);
    if (saving) return;
    if (!tokens.length) {
      setIssues([{ path: 'exclusions', message: strings.exclusions.emptyInput }]);
      setFocusRequest({});
      return;
    }
    setSaving(true);
    const result = await onAdd(tokens);
    setSaving(false);
    if (result.ok) {
      setText('');
      setIssues(null);
    } else {
      setIssues(result.issues);
      setFocusRequest({});
    }
  };

  const remove = async (domain: string) => {
    const result = await onRemove(domain);
    setIssues(result.ok ? null : result.issues);
    setFocusRequest({});
  };

  const inputId = `${uid}-input`;
  const errorId = `${uid}-error`;
  const hasIssues = !!issues?.length;

  return (
    <div className="exclusions">
      <form className="exclusion-form" noValidate onSubmit={(e) => void add(e)}>
        <div className="field">
          <label htmlFor={inputId}>{t.inputLabel}</label>
          <div className="inline-field">
            <input
              ref={input}
              id={inputId}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={text}
              placeholder={t.inputPlaceholder}
              aria-invalid={hasIssues ? true : undefined}
              aria-describedby={`${inputId}-hint${hasIssues ? ` ${errorId}` : ''}`}
              onChange={(e) => setText(e.target.value)}
            />
            <button type="submit" className="btn btn-primary" aria-disabled={saving}>
              {t.add}
            </button>
          </div>
          <p id={`${inputId}-hint`} className="field-hint">
            {t.inputHint}
          </p>
          {hasIssues && (
            <div id={errorId} className="field-error" role="alert">
              {issues.map(({ path, message }) => (
                <p key={`${path}-${message}`}>{message}</p>
              ))}
            </div>
          )}
        </div>
      </form>

      {exclusions.length ? (
        <ul className="chips chips-removable" aria-label={t.listLabel}>
          {exclusions.map((domain) => (
            <li key={domain} className="chip chip-pop">
              <span>{domain}</span>
              <button
                type="button"
                className="chip-remove"
                aria-label={t.remove(domain)}
                onClick={() => void remove(domain)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty-note">{t.empty}</p>
      )}
    </div>
  );
}
