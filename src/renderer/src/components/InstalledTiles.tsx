import { AppWindow, Check, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { InstalledApp } from '../../../shared/contracts';
import { appFileName, appKey } from '../../../shared/vpn';
import type { VpnHandle } from '../hooks/useVpn';
import { strings } from '../strings';
import './InstalledTiles.css';

interface InstalledTilesProps {
  apps: readonly string[];
  busy: boolean;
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
  const term = query.trim().toLowerCase();
  return [...selected, ...Array.from(available.values(), (item) => ({ ...item, selected: false }))].filter(
    ({ name, path }) => name.toLowerCase().includes(term) || appKey(path).includes(term),
  );
}

export function InstalledTiles({ apps, busy, exec }: InstalledTilesProps) {
  const [installed, setInstalled] = useState<InstalledApp[]>([]);
  const [query, setQuery] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const rows = await window.zapret.vpn.listInstalledApps();
        if (current) setInstalled(rows);
      } catch {
        if (current) setInstalled([]);
      } finally {
        if (current) setLoading(false);
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [refresh]);

  const tiles = programTiles(apps, installed, query);
  return (
    <section className="block installed-programs" aria-labelledby="vpn-selected-title">
      <div className="section-head">
        <h2 id="vpn-selected-title">{strings.vpn.selectedTitle}</h2>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => void exec((api) => api.addApp('selected'))}
        >
          <Plus size={16} aria-hidden="true" /> {strings.vpn.addApp}
        </button>
      </div>
      <p className="section-hint" id="program-protection">
        Выбор включает Kill switch и режим «Только выбранные программы». Брандмауэр сразу блокирует прямой выход в
        интернет для всего списка даже без VPN. При обрыве VPN приложение попросит выбранные программы закрыть окна.
      </p>
      <div className="installed-search">
        <div className="field">
          <input
            type="search"
            aria-label="Поиск программ по названию или пути"
            placeholder="Название или путь к .exe"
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
      <p role="status" className="installed-count">
        Выбрано {apps.length}.{' '}
        {loading
          ? 'Ищем программы…'
          : !installed.length
            ? 'Список недоступен. Добавьте .exe вручную.'
            : !tiles.length
              ? 'Совпадений нет.'
              : 'Показано ' + tiles.length + '.'}
      </p>
      {tiles.length > 0 && (
        <div
          className="installed-grid"
          role="group"
          aria-labelledby="vpn-selected-title"
          aria-describedby="program-protection"
        >
          {tiles.map(({ name, path, icon, selected }) => (
            <button
              type="button"
              key={appKey(path)}
              className="installed-tile"
              aria-pressed={selected}
              disabled={busy || (loading && !selected)}
              title={path}
              onClick={() =>
                void exec((api) => (selected ? api.removeApp('selected', path) : api.selectInstalledApp(path)))
              }
            >
              {icon ? <img src={icon} width={20} height={20} alt="" /> : <AppWindow size={20} aria-hidden="true" />}
              <span className="installed-name">{name}</span>
              {selected ? <Check size={18} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
              <span className="installed-path">{path}</span>
            </button>
          ))}
        </div>
      )}
      <p className="installed-note">
        Проверьте путь к .exe. Если ярлык открывает лаунчер, добавьте и саму программу вручную.
      </p>
    </section>
  );
}
