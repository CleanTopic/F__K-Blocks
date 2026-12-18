import { strings } from '../strings';
import type { View } from './Sidebar';

/** Page title for assistive technology. The sidebar already shows the current section, so it is not drawn. */
export function PageHeading({ view }: { view: View }) {
  return <h1 className="sr-only">{strings.heading[view]}</h1>;
}
