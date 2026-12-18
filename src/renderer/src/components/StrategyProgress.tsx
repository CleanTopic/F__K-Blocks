import type { ZapretState } from '../../../shared/contracts';
import { strings } from '../strings';

interface StrategyProgressProps {
  progress: NonNullable<ZapretState['progress']>;
  /** Caption of the bar; defaults to the one of the ready-made strategies. */
  caption?: string;
}

/** "Strategy N of M" caption with a progress bar. */
export function StrategyProgress({ progress, caption = strings.progress.caption }: StrategyProgressProps) {
  const ratio = progress.total > 0 ? Math.max(0, Math.min(1, progress.current / progress.total)) : 0;
  return (
    <div className="progress-block">
      <div className="progress-caption">
        <span>{caption}</span>
        <span>{strings.progress.of(progress.current, progress.total)}</span>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={caption}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.current}
      >
        <span style={{ transform: `scaleX(${ratio})` }} />
      </div>
    </div>
  );
}
