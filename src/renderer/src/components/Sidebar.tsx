import { Activity, ListChecks, ShieldHalf } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { strings } from '../strings';

export type View = 'status' | 'services' | 'vpn';

interface SidebarProps {
  view: View;
  onNavigate: (view: View) => void;
}

const ITEMS: readonly { view: View; label: string; Icon: LucideIcon }[] = [
  { view: 'status', label: strings.sidebar.navStatus, Icon: Activity },
  { view: 'services', label: strings.sidebar.navServices, Icon: ListChecks },
  { view: 'vpn', label: strings.sidebar.navVpn, Icon: ShieldHalf },
];

export function Sidebar({ view, onNavigate }: SidebarProps) {
  const t = strings.sidebar;
  return (
    <aside className="sidebar">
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
                <Icon size={18} aria-hidden="true" /> <span>{label}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}
