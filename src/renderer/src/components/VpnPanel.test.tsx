import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { VpnState } from '../../../shared/contracts';
import { defaultVpnSettings } from '../../../shared/vpn';
import { useVpn } from '../hooks/useVpn';
import { strings } from '../strings';
import { VpnPanel } from './VpnPanel';

vi.mock('../hooks/useVpn', () => ({ useVpn: vi.fn() }));

const t = strings.vpn;
function render(sandbox: boolean, selected = false, active = false, patch: Partial<VpnState> = {}) {
  const state: VpnState = {
    phase: active ? 'on' : 'off',
    detail: '',
    supported: true,
    engineInstalled: true,
    killSwitchActive: active,
    settings: { ...defaultVpnSettings(), routingMode: selected ? 'selected' : 'all' },
    profiles: [],
    log: [],
    ...patch,
  };
  vi.mocked(useVpn).mockReturnValue({ state, loading: false, error: null, reload: vi.fn(), run: vi.fn() });
  return renderToStaticMarkup(<VpnPanel sandbox={sandbox} />);
}

describe('VpnPanel', () => {
  it('keeps profiles on the connection screen and points to sandbox', () => {
    const html = render(false);
    expect(html).toContain(t.importLabel);
    expect(html).toContain(strings.sidebar.navSandbox);
    expect(html).not.toContain(t.blockedTitle);
  });

  it('groups subscriptions by ID and translates location labels for country searches', () => {
    const profile = { kind: 'vless' as const, endpoint: 'server.example:443', summary: 'TLS', subscription: 'Example' };
    const html = render(false, false, false, {
      profiles: [
        { ...profile, id: 'a', subscriptionId: 'one', name: '🇩🇪 Berlin' },
        { ...profile, id: 'b', subscriptionId: 'one', name: 'NL Amsterdam' },
        { ...profile, id: 'c', subscriptionId: 'two', name: 'FI Helsinki' },
      ],
    });
    expect(html).toContain(t.search);
    expect(html).toContain('DE · Германия');
    expect(html).toContain('Нидерланды');
    expect(html).toContain('Финляндия');
    expect(html.match(/aria-label="Обновить подписку Example"/g)).toHaveLength(2);
  });

  it('keeps Cisco separate from the built-in VPN and Sandbox', () => {
    expect(render(false)).toContain(t.ciscoMissing);
    expect(render(false, false, false, { ciscoInstalled: true })).not.toContain(t.ciscoMissing);
    expect(render(true)).not.toContain(t.ciscoOpen);
  });

  it('shows the inactive kill switch and app controls before connecting', () => {
    const html = render(true);
    expect(html).not.toContain(t.importLabel);
    expect(html).toContain('Подключить VPN');
    expect(html).toContain(t.bypassTitle);
    expect(html).toContain(t.blockedTitle);
    expect(html).toContain(t.killSwitchNeedsSelected);
    expect(html).toMatch(/<button[^>]*disabled[^>]*aria-checked="false"[^>]*aria-label="Kill switch/);
  });

  it('distinguishes the saved preference from active firewall protection', () => {
    const html = render(true, true);
    expect(html).toContain(t.selectedTitle);
    expect(html).not.toContain(t.bypassTitle);
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*aria-checked="true"[^>]*aria-label="Kill switch/);
    expect(html).toContain(t.killSwitchOff);
    expect(render(true, true, true)).toContain(t.killSwitchOn);
  });
});
