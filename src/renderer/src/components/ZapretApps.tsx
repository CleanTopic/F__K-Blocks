import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { withApp, withoutApp } from '../../../shared/vpn';
import type { SettingsHandle } from '../hooks/useSettings';
import { ProgramPicker } from './InstalledTiles';

interface ZapretAppsProps {
  saved: readonly string[];
  save: SettingsHandle['save'];
}

export function ZapretApps({ saved, save }: ZapretAppsProps) {
  const [opened, setOpened] = useState(false);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const apps = draft ?? saved;
  const dirty = apps.length !== saved.length || apps.some((path) => !saved.includes(path));
  const select = (next: string[] | null) => {
    setError('');
    setDraft(next);
  };
  const apply = async () => {
    if (!draft || saving) return;
    setSaving(true);
    const result = await save((current) => ({ ...current, zapretApps: draft }));
    setSaving(false);
    if (result.ok) select(null);
    else setError(result.issues[0]?.message || 'Не удалось сохранить список программ.');
  };
  return (
    <details
      className="details app-picker"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary id="zapret-apps-title">
        Приложения zapret · {saved.length ? 'выбрано ' + saved.length : 'по сервисам'}
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      {opened && (
        <div className="detail-body">
          <p className="section-hint" id="program-protection">
            Выберите программы вместо списка сервисов. Режим рассчитан на прямые подключения без VPN. Внутри туннеля
            zapret не видит исходную программу. При отключении VPN приложения с Kill Switch останутся без сети.
          </p>
          <p className="section-hint">
            Для TLS стратегия подбирается по доменам. Для HTTP, QUIC и Discord/STUN используются готовые правила.
            IP-адрес не меняется. Если программа использует отдельный сетевой процесс, выберите и его.
          </p>
          <ProgramPicker
            titleId="zapret-apps-title"
            apps={apps}
            busy={saving}
            onToggle={(path, selected) => select(selected ? withoutApp(apps, path) : withApp(apps, path))}
          >
            {(loading) => (
              <>
                {error && (
                  <p className="form-errors" role="alert">
                    {error}
                  </p>
                )}
                {dirty && (
                  <div className="sandbox-draft">
                    <p role="status">
                      {apps.length
                        ? 'При следующем запуске zapret будет обрабатывать только выбранные программы.'
                        : 'После применения вернётся обычный режим по сервисам.'}
                    </p>
                    <div className="vpn-controls">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={saving || (loading && !!apps.length)}
                        onClick={() => void apply()}
                      >
                        Применить
                      </button>
                      <button type="button" className="btn" disabled={saving} onClick={() => select(null)}>
                        Отменить изменения
                      </button>
                    </div>
                  </div>
                )}
                {!!apps.length && (
                  <button className="btn btn-small" type="button" disabled={saving} onClick={() => select([])}>
                    Снять все отметки
                  </button>
                )}
              </>
            )}
          </ProgramPicker>
        </div>
      )}
    </details>
  );
}
