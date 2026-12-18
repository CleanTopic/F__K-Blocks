import { Activity } from 'lucide-react';
import { strings } from '../strings';

export function Sidebar() {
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
      <div className="nav-active" aria-current="page">
        <Activity size={17} /> {t.navStatus}
      </div>
      <div className="sidebar-foot">
        {t.footLine1}
        <br />
        <span>{t.footLine2}</span>
      </div>
    </aside>
  );
}
