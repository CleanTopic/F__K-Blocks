import { strings } from '../strings';
import type { View } from './Sidebar';

export function PageHeading({ view }: { view: View }) {
  const t = strings.heading[view];
  return (
    <div className="heading">
      <div>
        <div className="eyebrow">{t.eyebrow}</div>
        <h1>{t.title}</h1>
        <p>{t.subtitle}</p>
      </div>
      <div className="heading-mark">
        {`${strings.heading.mark} `}
        <span>{t.markIndex}</span>
      </div>
    </div>
  );
}
