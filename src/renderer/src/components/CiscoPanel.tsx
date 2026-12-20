import { useEffect, useState } from 'react';
import type { CiscoStatus } from '../../../shared/contracts';
import { strings } from '../strings';

const t = strings.vpn;

export function CiscoPanel({
  installed,
  busy,
  blocked,
  open,
}: {
  installed: boolean;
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
      {error && (
        <p className="form-errors" role="alert">
          {error}
        </p>
      )}
      {(available || connected) && (
        <>
          <p className="section-hint">{t.ciscoHint}</p>
          <div className="installed-search">
            {!connected && (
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
            <button
              type="button"
              className="btn btn-primary"
              disabled={pending || busy || (!connected && (blocked || !host.trim()))}
              onClick={() => void action()}
            >
              {connected ? 'Отключить Cisco' : 'Подключить Cisco'}
            </button>
            <button type="button" className="btn" disabled={pending || busy || blocked || !available} onClick={open}>
              {t.ciscoOpen}
            </button>
          </div>
          {blocked && !connected && <p className="section-hint">{t.ciscoBusy}</p>}
        </>
      )}
    </section>
  );
}
