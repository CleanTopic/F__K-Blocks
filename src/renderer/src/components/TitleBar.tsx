import { Minus, Square, X } from 'lucide-react';
import { strings } from '../strings';

interface TitleBarProps {
  maximized: boolean;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

/** Custom frameless-window title bar: brand, drag region and minimize / maximize / close buttons. */
export function TitleBar({ maximized, onMinimize, onToggleMaximize, onClose }: TitleBarProps) {
  const t = strings.titleBar;
  return (
    <header className="titlebar">
      <div className="brand">
        <svg viewBox="0 0 32 32" aria-hidden="true">
          <path fill="currentColor" d="M4 5h24v7H12v4h12v7H12v4H4z" />
        </svg>
        <span>
          F__K <b>{t.brandBold}</b>
        </span>
        <span className="beta-badge" title={t.betaTitle}>
          {t.beta}
        </span>
      </div>
      <div className="window-controls">
        <button type="button" aria-label={t.minimize} title={t.minimize} onClick={onMinimize}>
          <Minus size={16} />
        </button>
        <button
          type="button"
          aria-label={maximized ? t.restoreAria : t.maximizeAria}
          title={maximized ? t.restore : t.maximize}
          onClick={onToggleMaximize}
        >
          <Square size={13} />
        </button>
        <button type="button" className="close" aria-label={t.close} title={t.close} onClick={onClose}>
          <X size={17} />
        </button>
      </div>
    </header>
  );
}
