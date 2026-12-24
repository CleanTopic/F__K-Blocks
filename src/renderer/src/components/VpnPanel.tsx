import { Plus } from 'lucide-react';
import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { VpnAppList, VpnProfileInfo, VpnState } from '../../../shared/contracts';
import { appFileName, localMacSandbox } from '../../../shared/vpn';
import { useVpn } from '../hooks/useVpn';
import type { VpnHandle } from '../hooks/useVpn';
import { strings } from '../strings';
import { InstalledTiles } from './InstalledTiles';
import { AppRoutes } from './AppRoutes';
import { CiscoPanel } from './CiscoPanel';
import { Switch } from './Switch';

const t = strings.vpn;
/** The DNS rules are re-made with the sandbox rules, which can only be changed while no tunnel is being set up. */
const CAN_EDIT_DNS: readonly VpnState['phase'][] = ['off', 'error', 'blocked'];

/** Screen "VPN": experimental switch, connection, profiles and the per-program lists. */
export function VpnPanel({ sandbox = false, onRoutesSaved }: { sandbox?: boolean; onRoutesSaved?: () => void }) {
  const { state, loading, error, reload, run } = useVpn();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (loading)
    return (
      <p className="loading-note" role="status">
        {t.loading}
      </p>
    );
  if (!state) {
    return (
      <div className="notice notice-error" role="alert">
        <p>{error}</p>
        <button type="button" className="btn" onClick={reload}>
          {t.retry}
        </button>
      </div>
    );
  }

  /** Runs a command and shows its error above the sections. Empty messages (cancelled dialogs) are not errors. */
  const exec = async (command: Parameters<VpnHandle['run']>[0]): Promise<boolean> => {
    setMessage(null);
    setBusy(true);
    const failure = await run(command);
    setBusy(false);
    if (failure) setMessage(failure);
    return failure === null;
  };

  const active = state.profiles.find((profile) => profile.id === state.settings.activeProfileId) ?? null;
  const switching = state.phase === 'starting' || state.phase === 'stopping';
  const held = !!state.macos && state.phase === 'blocked';
  const connected = held || state.phase === 'on' || state.phase === 'starting' || state.phase === 'reconnecting';
  const blocked = state.phase === 'blocked';
  const selectedMode = state.settings.routingMode === 'selected';
  const local = state.macos && localMacSandbox(state.appRoutes, state.settings.macKillSwitch);
  const blockReason = !state.supported
    ? t.unsupported
    : !state.settings.experimental
      ? t.needsExperimental
      : !state.engineInstalled
        ? t.engineMissing
        : local
          ? null
          : !active
            ? t.needsProfile
            : state.macos && active.kind === 'awg'
              ? t.macAwg
              : null;
  const awg = active?.kind === 'awg';
  const cisco = state.supported && (!state.macos || sandbox) && (
    <CiscoPanel
      macos={state.macos}
      installed={!!state.ciscoInstalled}
      assignments={
        state.appRoutes
          ?.filter((r) => r.route === 'cisco')
          .map((r) => r.path)
          .join('|') ?? ''
      }
      busy={busy || switching}
      blocked={connected}
      open={() => void exec((api) => api.openCisco())}
    />
  );
  const routes = state.supported && !awg ? state.appRoutes : undefined;

  if (sandbox && state.macos) {
    return (
      <div className="services-screen vpn-screen">
        <section className="block" aria-labelledby="sandbox-title">
          <div className="section-head">
            <h2 id="sandbox-title" tabIndex={-1}>
              {strings.sidebar.navSandbox}
            </h2>
          </div>
          <div className="notice notice-warning" role="status">
            <p>{t.macSandbox}</p>
          </div>
          <p role="status">
            {local && state.phase === 'on' ? 'Sandbox включён' : t.phase[state.phase]}.{' '}
            {connected
              ? local
                ? 'Чтобы изменить правила, остановите Sandbox.'
                : 'Чтобы изменить правила, отключите VPN.'
              : (blockReason ?? 'Сохраните изменения перед подключением.')}
            {!local && active?.kind === 'vless' && <strong> Профиль VLESS · {active.name}</strong>}
          </p>
          <Switch
            label="Kill Switch для всего Mac"
            ariaLabel="Kill Switch для всего Mac"
            checked={!!state.settings.macKillSwitch}
            disabled={
              busy ||
              connected ||
              switching ||
              (!state.settings.macKillSwitch &&
                (state.settings.selectedApps.length > 0 ||
                  state.settings.bypassApps.length > 0 ||
                  !!state.appRoutes?.some((r) => r.route === 'cisco')))
            }
            onChange={(enabled) => void exec((api) => api.setKillSwitch(enabled))}
          />
          <p className="section-hint">
            Только полный VPN без назначений Cisco, VLESS и «Напрямую». Ограничивает новые прямые соединения на всём
            Mac, включая локальную сеть. При обрыве фильтр остаётся до отключения VPN или выхода из приложения. Ранее
            открытые соединения могут сохраниться.
          </p>
          {state.macRecovery && (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => void exec((api) => api.disconnect(true))}
            >
              Снять оставшийся фильтр Kill Switch
            </button>
          )}
          {held && <p role="alert">{state.detail}</p>}
          {connected && (
            <button
              className="btn"
              type="button"
              disabled={busy || switching}
              onClick={() => void exec((api) => api.disconnect())}
            >
              {held ? 'Снять блокировку' : local ? 'Остановить Sandbox' : 'Отключить VPN'}
            </button>
          )}
          {(message || state.phase === 'error') && (
            <p role="alert" className="form-errors">
              {message || state.detail}
            </p>
          )}
        </section>
        {cisco}
        <AppRoutes
          macos
          fullMac={!!state.settings.macKillSwitch}
          canConnect={!state.macRecovery && !connected && !blockReason}
          saved={state.appRoutes ?? []}
          busy={busy || switching || connected}
          live={connected}
          vless={active?.kind === 'vless'}
          exec={exec}
        />
      </div>
    );
  }

  if (sandbox) {
    return (
      <div className="services-screen vpn-screen">
        <section className="block" aria-labelledby="sandbox-title">
          <div className="section-head">
            <h2 id="sandbox-title" tabIndex={-1}>
              {strings.sidebar.navSandbox}
            </h2>
            {!connected && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || switching || !!blockReason || (selectedMode && !state.settings.selectedApps.length)}
                onClick={() => void exec((api) => api.connect())}
              >
                {blocked ? t.reconnect : 'Подключить VPN'}
              </button>
            )}
          </div>
          {!routes && <p className="section-hint">{t.sandboxHint}</p>}
          <p className="section-hint" role="status">
            {t.phase[state.phase]}. {state.killSwitchActive ? t.killSwitchOn : t.killSwitchOff}
          </p>
          {!connected && blockReason && <div className="notice notice-warning">{blockReason}</div>}
          {(blocked || state.phase === 'error') && state.detail && (
            <div role="alert" className="form-errors">
              {state.detail}
            </div>
          )}
          {message && (
            <div
              className="form-errors"
              role="alert"
              ref={(el) => {
                el?.scrollIntoView({ block: 'nearest' });
              }}
            >
              <p>{message}</p>
            </div>
          )}
        </section>
        {routes ? (
          <AppRoutes
            saved={routes}
            busy={busy || switching || state.phase === 'reconnecting'}
            vless={active?.kind === 'vless'}
            live={connected || state.killSwitchActive}
            exec={exec}
            onSaved={onRoutesSaved}
          />
        ) : (
          <InstalledTiles
            apps={state.settings.selectedApps}
            busy={busy || switching || state.phase === 'reconnecting' || !state.supported}
            live={state.phase === 'on'}
            awg={awg}
            exec={exec}
          />
        )}
        {cisco}
        <section className="block" aria-labelledby="vpn-mode-title">
          <div className="section-head">
            <h2 id="vpn-mode-title">{t.modeTitle}</h2>
          </div>
          <div className="vpn-controls" role="group" aria-label={t.modeLabel}>
            {(['all', 'selected'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`btn${state.settings.routingMode === mode ? ' btn-primary' : ''}`}
                aria-pressed={state.settings.routingMode === mode}
                disabled={busy || state.killSwitchActive}
                onClick={() => void exec((api) => api.setRoutingMode(mode))}
              >
                {mode === 'all' ? t.modeAll : t.modeSelected}
              </button>
            ))}
          </div>
          <p className="section-hint">{selectedMode ? t.modeSelectedHint : t.modeAllHint}</p>
          <div className="vpn-controls">
            <Switch
              checked={selectedMode && state.settings.killSwitch}
              disabled={!selectedMode || busy || state.killSwitchActive}
              onChange={(checked) => void exec((api) => api.setKillSwitch(checked))}
              label={t.killSwitchLabel}
              ariaLabel={t.killSwitchAria}
            />
          </div>
          <p className="section-hint">{selectedMode ? t.killSwitchHint : t.killSwitchNeedsSelected}</p>
          {selectedMode && state.settings.killSwitch && (
            <>
              <div className="vpn-controls">
                <Switch
                  checked={state.settings.strictDns}
                  disabled={busy || !CAN_EDIT_DNS.includes(state.phase)}
                  onChange={(checked) => void exec((api) => api.setStrictDns(checked))}
                  label={t.strictDnsLabel}
                  ariaLabel={t.strictDnsAria}
                />
              </div>
              <p className="section-hint">{t.strictDnsHint}</p>
            </>
          )}
        </section>

        {awg && (
          <div className="notice notice-warning" role="status">
            <p>{selectedMode ? t.awgSelected : t.awgNoRules}</p>
          </div>
        )}
        {!selectedMode && (
          <AppsSection
            list="bypass"
            title={t.bypassTitle}
            hint={t.bypassHint}
            apps={state.settings.bypassApps}
            busy={busy}
            exec={exec}
          />
        )}
        <AppsSection
          list="blocked"
          title={t.blockedTitle}
          hint={t.blockedHint}
          apps={state.settings.blockedApps}
          busy={busy}
          exec={exec}
          extra={
            <div className="vpn-controls">
              <Switch
                checked={state.settings.blockWithFirewall}
                onChange={(checked) => void exec((api) => api.setBlockWithFirewall(checked))}
                label={t.firewallLabel}
                ariaLabel={t.firewallAria}
              />
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div className="services-screen vpn-screen">
      <section className="block" aria-labelledby="vpn-title">
        <div className="section-head">
          <h2 id="vpn-title" tabIndex={-1}>
            {t.title} <span className="svc-meta">{t.badge}</span>
          </h2>
        </div>
        <p className="section-hint">{t.hint}</p>
        {message && (
          <div className="form-errors" role="alert">
            <p>{message}</p>
          </div>
        )}
        <div className="vpn-controls">
          <Switch
            checked={state.settings.experimental}
            onChange={(checked) => void exec((api) => api.setExperimental(checked))}
            label={t.experimentalLabel}
            ariaLabel={t.experimentalAria}
          />
        </div>
        {!state.supported && (
          <div className="notice notice-warning" role="status">
            <p>{t.unsupported}</p>
          </div>
        )}
        {state.macos && (
          <div className="notice notice-warning" role="status">
            <p>{t.macNotice}</p>
          </div>
        )}
        {state.macos && awg && (
          <div className="notice notice-warning" role="alert">
            <p>{t.macAwg}</p>
          </div>
        )}
        {state.supported && !state.engineInstalled && (
          <div className="notice notice-warning" role="status">
            <p>{t.engineMissing}</p>
          </div>
        )}
      </section>

      <section className={`block vpn-status ${state.phase}`} aria-labelledby="vpn-status-title">
        <div className="section-head">
          <h2 id="vpn-status-title">{local && connected ? 'Sandbox' : t.phase[state.phase]}</h2>
          <div className="vpn-controls">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || switching || (!connected && blockReason !== null)}
              onClick={() => void exec((api) => (connected ? api.disconnect() : api.connect()))}
            >
              {state.phase === 'starting'
                ? t.connecting
                : state.phase === 'stopping'
                  ? t.disconnecting
                  : held
                    ? 'Снять блокировку'
                    : local
                      ? connected
                        ? 'Остановить Sandbox'
                        : 'Запустить Sandbox'
                      : connected
                        ? t.disconnect
                        : blocked
                          ? t.reconnect
                          : t.connect}
            </button>
            {blocked && !state.macos && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => void exec((api) => api.disconnect(true))}
              >
                {t.unblock}
              </button>
            )}
          </div>
        </div>
        <p className="section-hint" role="status">
          {active && (
            <>
              <strong className="vpn-active">
                {active.name} · {active.endpoint}
              </strong>
              <br />
            </>
          )}
          {state.detail || (!connected && !blocked ? blockReason : null)}
        </p>
        {!state.macos && state.killSwitchActive && state.phase !== 'blocked' && (
          <p className="section-hint">{t.killSwitchOn}</p>
        )}
        <details className="vpn-log">
          <summary>{t.logSummary}</summary>
          {state.log.length ? <pre>{state.log.join('\n')}</pre> : <p className="empty-note">{t.logEmpty}</p>}
        </details>
      </section>

      <ProfilesSection state={state} busy={busy} exec={exec} />
      {cisco}
    </div>
  );
}

interface SectionProps {
  busy: boolean;
  exec: (command: Parameters<VpnHandle['run']>[0]) => Promise<boolean>;
}

// Windows often renders flag emoji as two letters. Show the region from the provider's label.
const regions = new Intl.DisplayNames(['ru'], { type: 'region', fallback: 'none' });
function region(name: string) {
  const flag = name.match(/[🇦-🇿]{2}/u)?.[0];
  const code = flag
    ? Array.from(flag, (c) => String.fromCharCode(c.codePointAt(0)! - 0x1f1e6 + 65)).join('')
    : name.match(/^([A-Z]{2})(?=[\s|_–-]|$)/)?.[1];
  const label = code && regions.of(code);
  return label ? code + ' · ' + label : undefined;
}

function ProfilesSection({ state, busy, exec }: SectionProps & { state: VpnState }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [feedback, setFeedback] = useState('');
  const [pending, setPending] = useState('');
  const locked = !['off', 'blocked', 'error'].includes(state.phase);
  const add = async (command: Parameters<VpnHandle['run']>[0], source: 'paste' | 'file' | 'refresh') => {
    if (busy || locked) return;
    setPending(source);
    setFeedback('');
    const ok = await exec(async (api) => {
      const result = await command(api);
      if (result.ok)
        setFeedback(source === 'refresh' ? t.refreshed : t.imported(result.added ?? 1, result.skipped ?? 0));
      return result;
    });
    setPending('');
    if (ok) {
      if (source === 'paste') setText('');
      setQuery('');
    }
  };

  const groups = new Map<string, VpnProfileInfo[]>();
  const filter = state.profiles.length > 1 ? query.trim().toLowerCase() : '';
  for (const p of state.profiles) {
    if (filter && ![p.subscription, p.name, p.endpoint, region(p.name)].some((v) => v?.toLowerCase().includes(filter)))
      continue;
    const id = p.subscriptionId ?? '';
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(p);
  }
  const row = (profile: VpnProfileInfo) => {
    const country = region(profile.name);
    const selected = profile.id === state.settings.activeProfileId;
    return (
      <li key={profile.id} className={selected ? 'svc-row is-active' : 'svc-row'}>
        <div className="svc-main">
          <div className="svc-title">
            <strong>{profile.name}</strong>
            <span className="svc-meta">
              {country && country + ' · '}
              {t.kind[profile.kind]}
            </span>
          </div>
          <p className="svc-url">
            <span>{profile.endpoint}</span> · {profile.summary}
          </p>
        </div>
        <div className="svc-actions">
          <button
            type="button"
            className="btn btn-small"
            aria-pressed={selected}
            aria-label={t.selectAria(profile.name)}
            disabled={busy || selected || locked}
            onClick={() => void exec((api) => api.selectProfile(profile.id))}
          >
            {selected ? t.selected : t.select}
          </button>
          <button
            type="button"
            className="btn btn-small btn-danger"
            aria-label={t.removeAria(profile.name)}
            disabled={busy || (selected && locked)}
            onClick={() => void exec((api) => api.removeProfile(profile.id))}
          >
            {t.remove}
          </button>
        </div>
      </li>
    );
  };
  return (
    <section className="block" aria-labelledby="vpn-profiles-title">
      <div className="section-head">
        <h2 id="vpn-profiles-title">
          {t.profilesTitle}
          <span className="svc-meta">{state.profiles.length}</span>
        </h2>
      </div>
      {locked && <p className="section-hint">{t.disconnectFirst}</p>}
      {state.profiles.length > 1 && (
        <div className="field vpn-profile-search">
          <input
            id="vpn-profile-search"
            type="search"
            aria-label={t.search}
            placeholder={t.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      {groups.size ? (
        <div className="vpn-profile-list">
          {[...groups].map(([key, profiles]) => {
            const first = profiles[0];
            return (
              <div key={key}>
                {(key || groups.size > 1) && (
                  <div className="vpn-group">
                    <strong>
                      {first.subscription || t.standalone} · {profiles.length}
                    </strong>
                    {key && (
                      <button
                        className="btn btn-small"
                        type="button"
                        disabled={busy || locked}
                        aria-label={t.refresh + ' ' + first.subscription}
                        onClick={() => void add((api) => api.refreshSubscription(first.id), 'refresh')}
                      >
                        {t.refresh}
                      </button>
                    )}
                  </div>
                )}
                <ul className="svc-list" aria-label={first.subscription || t.profilesLabel}>
                  {profiles.map(row)}
                </ul>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="empty-note">{state.profiles.length ? t.noMatches : t.emptyProfiles}</p>
      )}
      {pending === 'refresh' && (
        <p className="section-hint" role="status">
          {t.importing}
        </p>
      )}
      {feedback && (
        <p className="section-hint" role="status">
          {feedback}
        </p>
      )}
      <p className="section-hint">{t.profilesHint}</p>
      <form
        className="vpn-import"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) void add((api) => api.importProfile(text), 'paste');
        }}
      >
        <div className="field">
          <label htmlFor="vpn-import-text">{t.importLabel}</label>
          <textarea
            id="vpn-import-text"
            rows={3}
            disabled={busy || locked}
            autoComplete="off"
            spellCheck={false}
            value={text}
            placeholder={t.importPlaceholder}
            onChange={(event) => {
              setFeedback('');
              setText(event.target.value);
            }}
          />
        </div>
        <div className="vpn-controls">
          <button type="submit" className="btn btn-primary" disabled={busy || locked || !text.trim()}>
            {pending === 'paste' ? t.importing : t.importAdd}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || locked}
            onClick={() => void add((api) => api.importProfileFile(), 'file')}
          >
            {pending === 'file' ? t.importing : t.importFile}
          </button>
        </div>
      </form>
    </section>
  );
}

function AppsSection({
  list,
  title,
  hint,
  apps,
  busy,
  exec,
  extra,
}: SectionProps & {
  list: VpnAppList;
  title: string;
  hint: string;
  apps: readonly string[];
  extra?: React.ReactNode;
}) {
  const headingId = `vpn-${list}-title`;
  return (
    <section className="block" aria-labelledby={headingId}>
      <div className="section-head">
        <h2 id={headingId}>{title}</h2>
        <button type="button" className="btn" disabled={busy} onClick={() => void exec((api) => api.addApp(list))}>
          <Plus size={16} aria-hidden="true" /> {t.addApp}
        </button>
      </div>
      <p className="section-hint">{hint}</p>
      {apps.length ? (
        <ul className="svc-list" aria-label={t.appsLabel(title)}>
          {apps.map((path, index) => (
            <li key={path} className="svc-row" style={{ '--i': index } as CSSProperties}>
              <div className="svc-main">
                <div className="svc-title">
                  <strong>{appFileName(path)}</strong>
                </div>
                <p className="svc-url">
                  <span>{path}</span>
                </p>
              </div>
              <div className="svc-actions">
                <button
                  type="button"
                  className="btn btn-small btn-danger"
                  aria-label={t.removeAppAria(appFileName(path))}
                  disabled={busy}
                  onClick={() => void exec((api) => api.removeApp(list, path))}
                >
                  {t.removeApp}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty-note">{t.appsEmpty}</p>
      )}
      {extra}
    </section>
  );
}
