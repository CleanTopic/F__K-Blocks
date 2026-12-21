import { Activity, Box, ListChecks, Settings, ShieldHalf } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Heart } from 'lucide-react';
import { availableDonateIds, type DonateId } from '../../../shared/donate';
import { strings } from '../strings';

export type View = 'status' | 'services' | 'vpn' | 'sandbox' | 'settings';

interface SidebarProps {
  view: View;
  onNavigate: (view: View) => void;
  /** Screens that do not exist on this system (Sandbox on macOS). */
  hidden?: readonly View[];
}

const ITEMS: readonly { view: View; label: string; Icon: LucideIcon }[] = [
  { view: 'status', label: strings.sidebar.navStatus, Icon: Activity },
  { view: 'vpn', label: strings.sidebar.navVpn, Icon: ShieldHalf },
  { view: 'sandbox', label: strings.sidebar.navSandbox, Icon: Box },
  { view: 'settings', label: strings.sidebar.navSettings, Icon: Settings },
  { view: 'services', label: strings.sidebar.navServices, Icon: ListChecks },
];

export function Sidebar({ view, onNavigate, hidden = [] }: SidebarProps) {
  const t = strings.sidebar;
  return (
    <aside className="sidebar">
      <nav aria-label={t.navLabel}>
        <ul className="nav-list">
          {ITEMS.filter(({ view: id }) => !hidden.includes(id)).map(({ view: id, label, Icon }) => (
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
      <div className="sidebar-foot">
        <DonateBlock ids={availableDonateIds()} />
        <p className="sidebar-about">{t.about}</p>
      </div>
    </aside>
  );
}

/** Two quiet text buttons; the whole block is absent when no valid link is configured. */
export function DonateBlock({ ids }: { ids: readonly DonateId[] }) {
  const t = strings.sidebar;
  if (ids.length === 0) return null;
  const labels: Record<DonateId, { text: string; aria: string }> = {
    boosty: { text: t.donateBoosty, aria: t.donateOpenBoosty },
    donationAlerts: { text: t.donateAlerts, aria: t.donateOpenAlerts },
  };
  return (
    <section className="donate" aria-label={t.donateTitle}>
      <h2 className="donate-title">
        <Heart size={14} aria-hidden="true" /> {t.donateTitle}
      </h2>
      <div className="donate-buttons">
        {ids.map((id) => (
          <button
            key={id}
            type="button"
            className="donate-button"
            aria-label={labels[id].aria}
            onClick={() => void window.zapret?.openDonate?.(id)}
          >
            {labels[id].text}
          </button>
        ))}
      </div>
    </section>
  );
}
