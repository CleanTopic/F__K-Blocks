interface SwitchProps {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  /** Visible caption next to the switch. */
  label: string;
  /** Full accessible name; should contain the visible caption. */
  ariaLabel: string;
}

/** Toggle button (`role="switch"`) with a visible caption; Space / Enter toggle it natively. */
export function Switch({ checked, disabled, onChange, label, ariaLabel }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      disabled={disabled}
      aria-checked={checked}
      aria-label={ariaLabel}
      className="switch"
      onClick={() => onChange(!checked)}
    >
      <span className="switch-text">{label}</span>
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
    </button>
  );
}
