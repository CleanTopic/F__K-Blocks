import { useEffect, useState } from 'react';
import type { CiscoIsolationState, CiscoStatus } from '../../../shared/contracts';
import { strings } from '../strings';
import { Switch } from './Switch';

const t = strings.vpn;

export function ciscoMode(mode?: string) {
  switch (mode?.toLowerCase()) {
    case 'split include':
      return 'через VPN только сети из списка Cisco';
    case 'split exclude':
      return 'через VPN всё, кроме исключений Cisco';
    case 'tunnel all':
    case 'tunnel all traffic':
      return 'весь трафик через VPN';
    case 'drop all traffic':
      return 'трафик заблокирован';
    default:
      return mode || 'режим неизвестен';
  }
}

export function CiscoPanel({
  macos,
  installed,
  assignments,
  busy,
  blocked,
  open,
}: {
  macos?: boolean;
  installed: boolean;
  assignments: string;
  busy: boolean;
  blocked: boolean;
  open: () => void;
}) {
  const [host, setHost] = useState('');
  const [status, setStatus] = useState<CiscoStatus>();
  const [pending, setPending] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [waitUntil, setWaitUntil] = useState(0);
  useEffect(() => {
    let active = true;
    window.zapret.vpn
      .ciscoStatus()
      .then((result) => {
        if (active) setStatus(result);
      })
      .catch(() => {
        if (active) setError('Не удалось проверить подключение Cisco.');
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [refresh]);

  const connected = !!status?.connected;
  useEffect(() => {
    if (connected || pending || Date.now() >= waitUntil) return;
    const timer = setTimeout(() => {
      setPending(true);
      setRefresh((n) => n + 1);
    }, 1500);
    return () => clearTimeout(timer);
  }, [connected, pending, waitUntil]);
  const available = status?.installed ?? installed;
  const action = async () => {
    setPending(true);
    setError('');
    try {
      setStatus(
        await window.zapret.vpn.ciscoAction(connected ? 'disconnect' : 'connect', connected ? undefined : host.trim()),
      );
      setWaitUntil(connected ? 0 : Date.now() + 90_000);
    } catch {
      setError('Не удалось выполнить команду Cisco. Проверьте подключение в окне клиента.');
    } finally {
      setPending(false);
    }
  };
  return (
    <section className="block" aria-labelledby="cisco-title">
      <div className="section-head">
        <h2 id="cisco-title">{t.ciscoTitle}</h2>
        <button
          type="button"
          className="btn"
          disabled={pending || busy}
          onClick={() => {
            setPending(true);
            setError('');
            setRefresh((n) => n + 1);
          }}
        >
          Проверить Cisco
        </button>
      </div>
      <p className="section-hint" role="status">
        {pending
          ? 'Ждём ответа Cisco…'
          : connected
            ? ['Cisco подключён', status?.adapter, status?.addresses.join(', '), status?.message]
                .filter(Boolean)
                .join(' · ')
            : status?.message || (available ? 'Cisco не подключён' : t.ciscoMissing)}
      </p>
      {connected && (
        <p className="section-hint">
          IPv4 — {ciscoMode(status?.ipv4Mode)}. IPv6 — {ciscoMode(status?.ipv6Mode)}. Политика шлюза действует и для
          программ без назначения Cisco.
        </p>
      )}
      {error && (
        <p className="form-errors" role="alert">
          {error}
        </p>
      )}
      {macos && (
        <p className="section-hint">
          Для правил Cisco подключите раздельный туннель (Split Tunnel) в клиенте и нажмите «Проверить Cisco». Доступны
          только маршруты, разрешённые Cisco. Изоляция остальных программ доступна только в Windows.
          {assignments && !connected && !pending && ' Без подключения Cisco Sandbox с этими правилами не запустится.'}
        </p>
      )}
      {!macos && (
        <CiscoIsolation
          key={assignments}
          assigned={!!assignments}
          connected={connected}
          blocked={blocked}
          busy={busy || pending}
        />
      )}
      {(available || connected) && (
        <>
          {!macos && <p className="section-hint">{t.ciscoHint}</p>}
          <div className="installed-search">
            {!macos && !connected && (
              <div className="field">
                <input
                  aria-label="Сервер Cisco"
                  placeholder="vpn.example.org:443/group"
                  autoComplete="off"
                  disabled={busy || pending || blocked}
                  value={host}
                  onChange={(event) => setHost(event.target.value)}
                />
              </div>
            )}
            {!macos && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={pending || busy || (!connected && (blocked || !host.trim()))}
                onClick={() => void action()}
              >
                {connected ? 'Отключить Cisco' : 'Подключить Cisco'}
              </button>
            )}
            <button type="button" className="btn" disabled={pending || busy || blocked || !available} onClick={open}>
              {t.ciscoOpen}
            </button>
          </div>
          {!macos && blocked && !connected && <p className="section-hint">{t.ciscoBusy}</p>}
        </>
      )}
    </section>
  );
}

const isolationLabel = 'Разрешать Cisco только выбранным программам';

function CiscoIsolation({
  assigned,
  connected,
  blocked,
  busy,
}: {
  assigned: boolean;
  connected: boolean;
  blocked: boolean;
  busy: boolean;
}) {
  const [state, setState] = useState<CiscoIsolationState>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (busy || saving || !window.zapret.vpn.ciscoIsolation) return;
    let active = true;
    const read = () =>
      window.zapret.vpn
        .ciscoIsolation()
        .then((value) => {
          if (active) setState(value);
        })
        .catch(() => {
          if (active) setError('Не удалось проверить изоляцию Cisco.');
        });
    void read();
    const timer = state?.enabled ? setInterval(() => void read(), 5000) : undefined;
    return () => {
      clearInterval(timer);
      active = false;
    };
  }, [busy, connected, blocked, saving, state?.enabled]);
  async function change(enabled: boolean) {
    setSaving(true);
    setError('');
    try {
      setState(await window.zapret.vpn.ciscoIsolation(enabled));
    } catch {
      setError('Не удалось изменить изоляцию Cisco. Проверьте состояние брандмауэра Windows.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <Switch
        label={isolationLabel}
        ariaLabel={isolationLabel}
        checked={!!state?.enabled}
        disabled={!state || busy || saving || (!state.enabled && (blocked || !assigned || !connected))}
        onChange={(enabled) => void change(enabled)}
      />
      <p className="section-hint">
        Остальные программы вашей учётной записи Windows смогут выходить напрямую, где это разрешено. Сайты с
        обязательным маршрутом Cisco, например myip.com, могут стать недоступны. DNS и системные службы работают
        отдельно. Изоляция остальных программ завершится при выходе из F__K Blocks. Перед запуском VLESS выключите
        изоляцию.
      </p>
      <p className="section-hint" role="status">
        {saving
          ? 'Применяем правила Cisco…'
          : state?.message ||
            (state?.enabled
              ? state.active
                ? 'Изоляция Cisco активна.'
                : 'Изоляция Cisco пока не активна.'
              : !assigned
                ? 'Сначала сохраните назначение Cisco в Sandbox.'
                : blocked
                  ? 'Для включения отключите встроенный VPN.'
                  : !connected
                    ? 'Для включения подключите Cisco.'
                    : '')}
      </p>
      {error && (
        <p role="alert" className="form-errors">
          {error}
        </p>
      )}
    </>
  );
}
