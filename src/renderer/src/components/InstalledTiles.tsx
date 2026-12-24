import { AppWindow, Check, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { InstalledApp } from '../../../shared/contracts';
import { appFileName, appKey, isChatGptPackage, withApp, withoutApp } from '../../../shared/vpn';
import type { VpnHandle } from '../hooks/useVpn';
import { strings } from '../strings';
import './InstalledTiles.css';

interface InstalledTilesProps {
  apps: readonly string[];
  busy: boolean;
  live?: boolean;
  awg?: boolean;
  exec: (command: Parameters<VpnHandle['run']>[0]) => Promise<boolean>;
}

export function programTiles(apps: readonly string[], installed: readonly InstalledApp[], query: string) {
  const available = new Map(installed.map((item) => [appKey(item.path), item]));
  const selected = apps.map((path) => {
    const key = appKey(path);
    const item = available.get(key);
    available.delete(key);
    return { name: item?.name ?? appFileName(path), path, icon: item?.icon ?? null, selected: true };
  });
  const terms = query.toLowerCase().replace(/"/g, '').replace(/\//g, '\\').trim().split(/\s+/);
  return [...selected, ...Array.from(available.values(), (item) => ({ ...item, selected: false }))].filter(
    ({ name, path }) => {
      const text = name.toLowerCase() + ' ' + appKey(path).replace(/\//g, '\\');
      return terms.every((term) => text.includes(term));
    },
  );
}

export function InstalledTiles({ apps: saved, busy, exec, live = false, awg = false }: InstalledTilesProps) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const apps = live && draft ? draft : saved;
  const dirty = live && draft && (draft.length !== saved.length || draft.some((p) => !saved.includes(p)));
  if (!live && draft) setDraft(null);
  return (
    <section className="block installed-programs" aria-labelledby="vpn-selected-title">
      <div className="section-head">
        <h2 id="vpn-selected-title">{strings.vpn.selectedTitle}</h2>
        <button
          type="button"
          className="btn"
          disabled={busy || live}
          onClick={() => void exec((api) => api.addApp('selected'))}
        >
          <Plus size={16} aria-hidden="true" /> {strings.vpn.addApp}
        </button>
      </div>
      <p className="section-hint" id="program-protection">
        {live
          ? 'Отметьте программы и примените изменения. До переподключения действуют прежние правила. Для ручного выбора файла отключите VPN.'
          : 'Выбор включает Kill switch и режим «Только выбранные программы». Брандмауэр сразу блокирует прямой выход в интернет для всего списка даже без VPN. При обрыве VPN приложение попросит выбранные программы закрыть окна.'}
      </p>
      <ProgramPicker
        apps={apps}
        busy={busy}
        titleId="vpn-selected-title"
        onToggle={(path, selected) =>
          live
            ? setDraft(selected ? withoutApp(apps, path) : withApp(apps, path))
            : void exec((api) => (selected ? api.removeApp('selected', path) : api.selectInstalledApp(path)))
        }
      >
        {(loading) =>
          dirty && (
            <div className="sandbox-draft">
              <p role="status">
                Изменения не применены. VPN ненадолго отключится.{' '}
                {apps.length
                  ? awg
                    ? strings.vpn.awgSelected
                    : 'После подключения только выбранные программы пойдут через VPN с защитой Kill switch.'
                  : 'Список пуст. Защита Sandbox будет снята, включится режим «Весь трафик».'}
              </p>
              <div className="vpn-controls">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || loading}
                  onClick={async () => {
                    if (await exec((api) => api.applySandbox(draft))) setDraft(null);
                  }}
                >
                  Применить и переподключить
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

interface ProgramPickerProps {
  macos?: boolean;
  apps: readonly string[];
  busy: boolean;
  titleId: string;
  onToggle?: (path: string, selected: boolean) => void;
  routeControl?: (path: string, name: string) => React.ReactNode;
  children: (loading: boolean) => React.ReactNode;
}

export function ProgramPicker({ macos, apps, busy, titleId, onToggle, routeControl, children }: ProgramPickerProps) {
  const grid = useRef<HTMLDivElement>(null);
  const [installed, setInstalled] = useState<InstalledApp[]>([]);
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const rows = await window.zapret.vpn.listInstalledApps();
        if (current) {
          setInstalled(rows);
          setFailed(false);
        }
      } catch {
        // A failed scan keeps the previous list on screen.
        if (current) setFailed(true);
      } finally {
        if (current) setLoading(false);
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [refresh]);

  // Ask the OS only for icons near the viewport. A slow file never delays the list.
  useEffect(() => {
    if (!grid.current || !window.zapret?.vpn.installedAppIcon) return;
    let current = true;
    // Merge IPC replies per frame instead of rebuilding the whole catalog for each visible icon.
    const pending = new Map<string, string>();
    let frame = 0;
    const flush = () => {
      frame = 0;
      const icons = new Map(pending);
      pending.clear();
      setInstalled((rows) =>
        rows.map((row) => {
          const icon = icons.get(appKey(row.path));
          return icon ? { ...row, icon } : row;
        }),
      );
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          const file = (entry.target as HTMLElement).title;
          void window.zapret.vpn
            .installedAppIcon(file)
            .then((icon) => {
              if (!current || !icon) return;
              pending.set(appKey(file), icon);
              if (!frame) frame = requestAnimationFrame(flush);
            })
            .catch(() => undefined);
        }
      },
      { rootMargin: '150px' },
    );
    grid.current.querySelectorAll('[data-icon-missing]').forEach((tile) => observer.observe(tile));
    return () => {
      current = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [loading, query, apps, expanded]);

  const tiles = programTiles(apps, installed, query);
  return (
    <>
      <div className="installed-search">
        <div className="field">
          <input
            type="search"
            aria-label="Поиск программ по названию или пути"
            placeholder={macos ? 'Название или путь к .app' : 'Название или путь к .exe'}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn"
          disabled={loading || busy}
          onClick={() => {
            setLoading(true);
            setRefresh((n) => n + 1);
          }}
        >
          <RefreshCw size={16} aria-hidden="true" /> Обновить
        </button>
      </div>
      <div className="installed-summary">
        <p role="status" className="installed-count">
          Выбрано {apps.length}.{' '}
          {loading
            ? 'Ищем программы…'
            : failed
              ? 'Не удалось обновить список программ. Показан прежний, попробуйте ещё раз.'
              : !installed.length
                ? 'Список недоступен. Попробуйте обновить его.'
                : !tiles.length
                  ? 'Совпадений нет.'
                  : 'Найдено ' + tiles.length + '.'}
        </p>
        {tiles.length > 0 && (
          <button
            type="button"
            className="btn"
            aria-expanded={expanded}
            aria-controls="installed-grid"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Свернуть список' : 'Развернуть список'}
          </button>
        )}
      </div>
      {children(loading)}
      {tiles.length > 0 && (
        <div
          ref={grid}
          id="installed-grid"
          className={expanded ? 'installed-grid expanded' : 'installed-grid'}
          role="group"
          aria-labelledby={titleId}
          aria-describedby="program-protection"
        >
          {tiles.map(({ name, path, icon, selected }, index) => {
            const content = (
              <>
                {icon ? <img src={icon} width={32} height={32} alt="" /> : <AppWindow size={32} aria-hidden="true" />}
                <span className="installed-name">{name}</span>
                {selected && <Check className="installed-check" size={16} aria-hidden="true" />}
              </>
            );
            return routeControl ? (
              <label
                key={appKey(path)}
                className="installed-tile"
                style={{ '--i': index } as CSSProperties}
                data-assigned={selected}
                title={path}
                data-icon-missing={!icon || undefined}
              >
                {content}
                {routeControl(path, name)}
              </label>
            ) : (
              <button
                type="button"
                key={appKey(path)}
                className="installed-tile"
                style={{ '--i': index } as CSSProperties}
                aria-pressed={selected}
                disabled={busy || (loading && !selected)}
                data-icon-missing={!icon || undefined}
                title={path}
                onClick={() => onToggle?.(path, selected)}
              >
                {content}
              </button>
            );
          })}
        </div>
      )}
      <p className="installed-note">
        Наведите курсор на плитку, чтобы увидеть путь к файлу.
        {apps.some(isChatGptPackage) && ' Для ChatGPT также учитывается codex.exe, если он есть в пакете.'}
      </p>
    </>
  );
}
