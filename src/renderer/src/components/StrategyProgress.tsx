import type { ZapretState } from '../../../shared/contracts';
import { strings } from '../strings';

interface StrategyProgressProps {
  progress: NonNullable<ZapretState['progress']>;
}

/** "Strategy N of M" caption with a progress bar. */
export function StrategyProgress({ progress }: StrategyProgressProps) {
  const percent = progress.total > 0 ? Math.max(0, Math.min(100, (100 * progress.current) / progress.total)) : 0;
  return (
    <div className="progress-block">
      <div className="progress-caption">
        <span>{strings.progress.caption}</span>
        <span>
          {progress.current} / {progress.total}
        </span>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={strings.progress.caption}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.current}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
