import { useState } from 'react';
import type { AppRoute, AppRule } from '../../../shared/contracts';
import { appKey } from '../../../shared/vpn';
import type { VpnHandle } from '../hooks/useVpn';
import { ProgramPicker } from './InstalledTiles';

const labels: Record<AppRoute, string> = {
  cisco: 'Cisco',
  vless: 'VLESS',
  zapret: 'zapret',
  direct: 'Напрямую',
};

export function assignRoute(rules: AppRule[], path: string, route: AppRoute | '') {
  const key = appKey(path);
  const next = rules.filter((item) => appKey(item.path) !== key);
  if (route) next.push({ path, route });
  return next;
}

interface Props {
  saved: AppRule[];
  busy: boolean;
  live: boolean;
  vless: boolean;
  onSaved?: () => void;
  exec: (command: Parameters<VpnHandle['run']>[0]) => Promise<boolean>;
}

export function AppRoutes({ saved, busy, exec, onSaved, live, vless }: Props) {
  const [draft, setDraft] = useState<AppRule[] | null>(null);
  const rules = draft ?? saved;
  const removesLast = saved.some((rule) => rule.route === 'vless') && !rules.some((rule) => rule.route === 'vless');
  const routes = new Map(rules.map(({ path, route }) => [appKey(path), route]));
  const dirty = saved.length !== rules.length || saved.some(({ path, route }) => routes.get(appKey(path)) !== route);
  return (
    <section className="block installed-programs" aria-labelledby="app-routes">
      <div className="section-head">
        <h2 id="app-routes">Маршруты приложений</h2>
        {vless && (
          <button
            type="button"
            className="btn"
            disabled={busy || live || dirty}
            onClick={() => void exec((api) => api.addApp('selected'))}
          >
            Добавить .exe сразу в VLESS
          </button>
        )}
      </div>
      <p className="section-hint" id="program-protection">
        Выберите маршрут под значком программы. «По умолчанию» снимает назначение. Для отдельных сетевых процессов
        добавьте свои правила.
      </p>
      <p className="section-hint">
        Для Cisco нужен подключённый адаптер и разрешение шлюза. Блокировка других адресов для программы сохраняется
        после отключения Cisco. Для VLESS выберите и подключите профиль VLESS. Назначение включает Kill switch и режим
        «Только выбранные программы». Для zapret отключите встроенный VPN и включите zapret на прямом соединении.
        «Напрямую» использует маршрут Windows, включая политики Cisco.
      </p>
      <ProgramPicker
        titleId="app-routes"
        busy={busy}
        apps={rules.map(({ path }) => path)}
        routeControl={(path, name) => (
          <select
            aria-label={'Маршрут для ' + name}
            disabled={busy}
            value={routes.get(appKey(path)) ?? ''}
            onChange={(event) => setDraft(assignRoute(rules, path, event.target.value as AppRoute | ''))}
          >
            <option value="">По умолчанию</option>
            {Object.entries(labels).map(([route, label]) => (
              <option key={route} value={route} disabled={route === 'vless' && !vless}>
                {label}
              </option>
            ))}
          </select>
        )}
      >
        {() =>
          dirty && (
            <div className="sandbox-draft">
              <p role="status">
                Назначения заменят конфликтующие правила выбранных программ. VLESS может переподключиться, а zapret —
                перезапуститься.
              </p>
              {removesLast && (
                <p role="alert">Вы снимаете последнее назначение VLESS. VPN вернётся в режим «Весь трафик».</p>
              )}
              <div className="vpn-controls">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={async () => {
                    if (await exec((api) => api.applyRoutes(rules))) setDraft(null);
                    // A restart may fail after the new zapret settings have already been persisted.
                    onSaved?.();
                  }}
                >
                  Сохранить маршруты
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setDraft(null)}>
                  Отменить изменения
                </button>
              </div>
            </div>
          )
        }
      </ProgramPicker>
    </section>
  );
}
