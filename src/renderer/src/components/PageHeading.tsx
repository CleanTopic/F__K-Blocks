import { strings } from '../strings';

export function PageHeading() {
  const t = strings.heading;
  return (
    <div className="heading">
      <div>
        <div className="eyebrow">{t.eyebrow}</div>
        <h1>{t.title}</h1>
        <p>{t.subtitle}</p>
      </div>
      <div className="heading-mark">
        {`${t.mark} `}
        <span>{t.markIndex}</span>
      </div>
    </div>
  );
}
