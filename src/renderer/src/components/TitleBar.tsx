import { Minus, Square, X } from 'lucide-react';
import { strings } from '../strings';

interface TitleBarProps {
  /** Name of the current section, shown after the application name. */
  section: string;
  maximized: boolean;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

/** Custom frameless-window title bar: drag region plus minimize / maximize / close buttons. */
export function TitleBar({ section, maximized, onMinimize, onToggleMaximize, onClose }: TitleBarProps) {
  const t = strings.titleBar;
  return (
    <header className="titlebar">
      <div className="titlebar-title">
        {strings.appName} <span> / </span> {section}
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
