import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DonateBlock } from './Sidebar';

describe('DonateBlock', () => {
  it('renders nothing when no link is configured', () => {
    expect(renderToStaticMarkup(<DonateBlock ids={[]} />)).toBe('');
  });

  it('renders a button per configured link', () => {
    const html = renderToStaticMarkup(<DonateBlock ids={['boosty']} />);
    expect(html).toContain('Boosty');
    expect(html).not.toContain('DonationAlerts');
  });
});
