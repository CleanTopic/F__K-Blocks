import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DonateBlock, Sidebar } from './Sidebar';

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

it('shows zapret, VPN and sandbox first and marks the active page', () => {
  const html = renderToStaticMarkup(<Sidebar view="sandbox" onNavigate={() => {}} />);
  expect([...html.matchAll(/<span>(.*?)<\/span>/g)].map((match) => match[1])).toEqual([
    'zapret',
    'VPN',
    'sandbox',
    'Настройки',
    'Сервисы и исключения',
  ]);
  expect(html).toMatch(/aria-current="page"[^]*?<span>sandbox<\/span>/);
});

it('hides the screens that do not exist on this system', () => {
  const html = renderToStaticMarkup(<Sidebar view="vpn" onNavigate={() => {}} hidden={['sandbox']} />);
  expect([...html.matchAll(/<span>(.*?)<\/span>/g)].map((match) => match[1])).toEqual([
    'zapret',
    'VPN',
    'Настройки',
    'Сервисы и исключения',
  ]);
});
