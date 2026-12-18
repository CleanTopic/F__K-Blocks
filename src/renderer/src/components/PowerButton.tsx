import { Power } from 'lucide-react';
import { strings } from '../strings';

interface PowerButtonProps {
  /** Label of the action the button performs now (also its accessible name). */
  action: string;
  pending: boolean;
  disabled: boolean;
  onClick: () => void;
}

/** Large round power button with a caption underneath. */
export function PowerButton({ action, pending, disabled, onClick }: PowerButtonProps) {
  return (
    <div className="power-area">
      <button
        type="button"
        className="power-button"
        aria-label={action}
        title={action}
        disabled={disabled}
        onClick={onClick}
      >
        <Power aria-hidden="true" size={38} strokeWidth={1.7} />
      </button>
      <span>{pending ? strings.power.pending : action}</span>
    </div>
  );
}
