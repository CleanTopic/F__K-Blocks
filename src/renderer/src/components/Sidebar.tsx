import { Activity, ListChecks } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { strings } from '../strings';

export type View = 'status' | 'services';

interface SidebarProps {
  view: View;
  onNavigate: (view: View) => void;
}

const ITEMS: readonly { view: View; label: string; Icon: LucideIcon }[] = [
  { view: 'status', label: strings.sidebar.navStatus, Icon: Activity },
  { view: 'services', label: strings.sidebar.navServices, Icon: ListChecks },
];

export function Sidebar({ view, onNavigate }: SidebarProps) {
  const t = strings.sidebar;
  return (
    <aside className="sidebar">
      <div className="brand">
        <svg viewBox="0 0 32 32" aria-hidden="true">
          <path fill="currentColor" d="M4 5h24v7H12v4h12v7H12v4H4z" />
        </svg>
        <span>
          F__K <b>{t.brandBold}</b>
        </span>
      </div>
      <div className="sidebar-label">{t.sectionLabel}</div>
      <nav aria-label={t.navLabel}>
        <ul className="nav-list">
          {ITEMS.map(({ view: id, label, Icon }) => (
            <li key={id}>
              <button
                type="button"
                className="nav-item"
                aria-current={id === view ? 'page' : undefined}
                onClick={() => onNavigate(id)}
              >
                <Icon size={17} aria-hidden="true" /> <span>{label}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <div className="sidebar-foot">
        {t.footLine1}
        <br />
        <span>{t.footLine2}</span>
      </div>
    </aside>
  );
}
