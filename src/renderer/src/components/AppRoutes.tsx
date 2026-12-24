import { useState } from 'react';
import type { AppRoute, AppRule, RouteReport } from '../../../shared/contracts';
import { appKey, localMacSandbox } from '../../../shared/vpn';
import type { VpnHandle } from '../hooks/useVpn';
import { ProgramPicker } from './InstalledTiles';

const labels: Record<AppRoute, string> = {
  block: 'Запретить',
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
  macos?: boolean;
  canConnect?: boolean;
  fullMac?: boolean;
  saved: AppRule[];
  busy: boolean;
  live: boolean;
  vless: boolean;
  onSaved?: () => void;
  exec: (command: Parameters<VpnHandle['run']>[0]) => Promise<boolean>;
}

export function AppRoutes({ macos, fullMac, canConnect, saved, busy, exec, onSaved, live, vless }: Props) {
  const [draft, setDraft] = useState<AppRule[] | null>(null);
  const [report, setReport] = useState<RouteReport>();
  const safari = macos && (draft ?? saved).find((r) => r.path.endsWith('/Safari.app'));
  const samples = new Map(report?.apps.map((sample) => [appKey(sample.path), sample]));
  const rules = draft ?? saved;
  const removesLast = saved.some((rule) => rule.route === 'vless') && !rules.some((rule) => rule.route === 'vless');
  const routes = new Map(rules.map(({ path, route }) => [appKey(path), route]));
  const dirty = saved.length !== rules.length || saved.some(({ path, route }) => routes.get(appKey(path)) !== route);
  return (
    <section className="block installed-programs" aria-labelledby="app-routes">
      <div className="section-head">
        <h2 id="app-routes">Маршруты приложений</h2>
        {macos && canConnect && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || dirty || (!fullMac && !rules.length)}
            onClick={() => void exec((api) => api.connect())}
          >
            {fullMac ? 'Подключить VPN для всего Mac' : localMacSandbox(rules) ? 'Запустить Sandbox' : 'Подключить VPN'}
          </button>
        )}
        {!macos && vless && (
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
      {macos ? (
        <p className="section-hint" id="program-protection">
          {fullMac
            ? 'Включён Kill Switch для всего Mac. Для раздельных маршрутов сначала выключите его. Сейчас весь разрешённый трафик пойдёт через VPN.'
            : !rules.length
              ? 'Выберите приложения. Для полного VPN без правил откройте вкладку VPN.'
              : rules.some((r) => r.route === 'cisco')
                ? 'Приложения с меткой Cisco используют туннель Cisco, с меткой VLESS — выбранный профиль. Остальные следуют маршрутам macOS, кроме запрещённых.'
                : rules.some((r) => r.route === 'vless')
                  ? 'Через VPN пойдут только приложения с меткой VLESS. Остальные выйдут напрямую, кроме запрещённых.'
                  : 'Все приложения, кроме запрещённых, выйдут напрямую.'}{' '}
          «По умолчанию» снимает назначение.{' '}
          {!fullMac &&
            'DNS остаётся системным, включая запросы выбранных приложений. Имена сайтов могут быть видны DNS-серверу сети.'}{' '}
          {safari && (
            <strong>
              {safari.path === '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app'
                ? 'Правило Safari охватывает его отдельный сетевой процесс WebKit. Для проверки откройте новое соединение.'
                : 'Safari может открывать соединения через общий процесс WebKit. Для вкладок маршрут и запрет не гарантированы.'}
            </strong>
          )}
        </p>
      ) : (
        <>
          <p className="section-hint" id="program-protection">
            Выберите маршрут под значком программы. «По умолчанию» снимает назначение. Для отдельных сетевых процессов
            добавьте свои правила.
          </p>
          <p className="section-hint">
            Для Cisco нужен подключённый адаптер и разрешение шлюза. Блокировка других адресов для программы сохраняется
            после отключения Cisco. Для VLESS выберите и подключите профиль VLESS. Назначение включает Kill switch и
            режим «Только выбранные программы». Для zapret отключите встроенный VPN и включите zapret на прямом
            соединении. «Напрямую» следует маршрутам Windows. Для некоторых сайтов Cisco может направлять через VPN даже
            программы без назначения.
          </p>
          <RouteDiagnostics report={report} update={setReport} busy={busy} />
        </>
      )}
      <ProgramPicker
        macos={macos}
        titleId="app-routes"
        busy={busy}
        apps={rules.map(({ path }) => path)}
        routeControl={(path, name) => {
          const sample = samples.get(appKey(path));
          return (
            <>
              <select
                aria-label={'Маршрут для ' + name}
                disabled={busy}
                value={routes.get(appKey(path)) ?? ''}
                onChange={(event) => setDraft(assignRoute(rules, path, event.target.value as AppRoute | ''))}
              >
                <option value="">По умолчанию</option>
                {Object.entries(labels)
                  .filter(([id]) => (macos ? id !== 'zapret' : id !== 'block'))
                  .map(([route, label]) => (
                    <option
                      key={route}
                      value={route}
                      disabled={(route === 'vless' && !vless) || (fullMac && route !== 'block')}
                    >
                      {label}
                    </option>
                  ))}
              </select>
              {sample && (
                <small className="tcp-sample">
                  {sample.adapters.join(' · ')} · {sample.count} TCP
                </small>
              )}
            </>
          );
        }}
      >
        {() =>
          dirty && (
            <div className="sandbox-draft">
              {!macos && (
                <p role="status">
                  Назначения заменят конфликтующие правила выбранных программ. VLESS может переподключиться, а zapret —
                  перезапуститься.
                </p>
              )}
              {removesLast &&
                (macos ? (
                  <p role="alert">После сохранения ни одно приложение не будет направлено через VLESS из Sandbox.</p>
                ) : (
                  <p role="alert">
                    Вы снимаете последнее назначение VLESS. Активный VLESS отключится. Режим «Только выбранные
                    программы» сохранится.
                  </p>
                ))}
              <div className="vpn-controls">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={async () => {
                    if (await exec((api) => api.applyRoutes(rules))) {
                      setDraft(null);
                      setReport(undefined);
                    }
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

function RouteDiagnostics({
  report,
  update,
  busy,
}: {
  report?: RouteReport;
  update: (report?: RouteReport) => void;
  busy: boolean;
}) {
  const [host, setHost] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  async function check(domain?: string) {
    setRunning(true);
    setError('');
    update();
    try {
      update(await window.zapret.vpn.routeCheck(domain));
    } catch {
      setError('Не удалось проверить маршруты. Проверьте подключение и имя сайта.');
    } finally {
      setRunning(false);
    }
  }
  return (
    <div className="route-check">
      <div className="installed-search">
        <button className="btn" type="button" disabled={busy || running} onClick={() => void check()}>
          Показать TCP на плитках
        </button>
        <div className="field">
          <input
            aria-label="Домен для проверки маршрута"
            autoComplete="off"
            disabled={running || busy}
            value={host}
            placeholder="www.myip.com"
            onChange={(event) => setHost(event.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy || running || !host.trim()}
          onClick={() => void check(host.trim())}
        >
          Проверить сайт и IP
        </button>
      </div>
      <p className="installed-note">
        Маршрут сайта определяем по DNS и таблице Windows. Внешний IP проверяем отдельно через api.ipify.org и
        checkip.amazonaws.com.
      </p>
      {running && <p role="status">Проверяем маршруты…</p>}
      {error && (
        <p className="form-errors" role="alert">
          {error}
        </p>
      )}
      {report && <RouteResults report={report} />}
    </div>
  );
}

export function RouteResults({ report }: { report: RouteReport }) {
  return (
    <div role="status" className="installed-note">
      {report.message && <p>{report.message}</p>}
      {report.sites.map(({ host, adapter, address, publicIp }) => (
        <p key={host + ' ' + address + (publicIp ? ' probe' : '')}>
          <strong>{host}</strong> · {address} → {adapter}
          {publicIp && ' · внешний IP ' + publicIp}
        </p>
      ))}
      <p>
        {report.apps.length
          ? 'На плитках показаны адаптеры активных TCP-соединений на момент проверки. У туннеля TUN конечный выход может отличаться.'
          : 'У программ нет видимых активных TCP-соединений.'}
      </p>
    </div>
  );
}
