import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { VpnState } from '../../../shared/contracts';
import { defaultVpnSettings } from '../../../shared/vpn';
import { useVpn } from '../hooks/useVpn';
import { strings } from '../strings';
import { VpnPanel } from './VpnPanel';
import { assignRoute, RouteResults } from './AppRoutes';
import { ciscoMode } from './CiscoPanel';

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

describe('VpnPanel on macOS', () => {
  const vless = { kind: 'vless' as const, endpoint: 'server.example:443', summary: 'TLS', name: 'Test' };

  it('explains the password request and what is missing, and shows no Cisco or per-program sections', () => {
    const html = render(false, false, false, { macos: true, profiles: [{ ...vless, id: 'a' }] });
    expect(html).toContain('спросит пароль администратора');
    expect(html).toContain('Kill Switch доступен только для полного VPN. AmneziaWG на macOS недоступен.');
    expect(html).not.toContain(t.ciscoTitle);
  });

  it('refuses AmneziaWG profiles with a clear reason', () => {
    const html = render(false, false, false, {
      macos: true,
      settings: { ...defaultVpnSettings(), experimental: true, activeProfileId: 'b' },
      profiles: [{ ...vless, id: 'b', kind: 'awg' as const }],
    });
    expect(html).toContain(t.macAwg);
  });

  it('connects from Sandbox with the current VLESS profile and offers disconnect during a session', () => {
    const patch = {
      macos: true,
      settings: { ...defaultVpnSettings(), experimental: true, activeProfileId: 'a' },
      profiles: [{ ...vless, id: 'a' }],
    };
    const off = render(true, false, false, patch);
    expect(off).toContain('Профиль VLESS · Test');
    expect(off).toContain('Подключить VPN');
    expect(off).toMatch(/<button[^>]+disabled[^>]*>Подключить VPN/);
    const assigned = render(true, true, false, {
      ...patch,
      appRoutes: [{ path: '/Applications/Test.app', route: 'block' }],
    });
    expect(assigned).toContain('выйдут напрямую');
    expect(assigned).toContain('DNS остаётся системным');
    const on = render(true, false, true, patch);
    expect(on).toContain('Отключить VPN');
    expect(on).not.toContain('Подключить VPN');
  });

  it('offers Mac filter recovery and keeps the selected-app mode separate', () => {
    const recovery = render(true, false, false, { macos: true, macRecovery: true });
    expect(recovery).toContain('Снять оставшийся фильтр Kill Switch');
    const selected = render(true, true, false, {
      macos: true,
      settings: { ...defaultVpnSettings(), routingMode: 'selected', selectedApps: ['/Applications/Firefox.app'] },
    });
    expect(selected.match(/<button[^>]+aria-label="Kill Switch для всего Mac"[^>]*>/)?.[0]).toContain('disabled');
    const held = render(true, false, false, { macos: true, phase: 'blocked', killSwitchActive: true });
    expect(held).toContain('Снять блокировку');
    expect(held).not.toContain('Подключить VPN');
  });

  it('explains the dedicated WebKit process for Cryptex Safari', () => {
    const html = render(true, false, false, {
      macos: true,
      appRoutes: [{ path: '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app', route: 'vless' }],
    });
    expect(html).toContain('отдельный сетевой процесс WebKit');
    expect(html).toContain('только приложения с меткой VLESS');
  });

  it('does not imply a dedicated helper for other Safari installs', () => {
    const html = render(true, false, false, {
      macos: true,
      appRoutes: [{ path: '/Applications/Safari.app', route: 'block' }],
    });
    expect(html).toContain('общий процесс WebKit');
    expect(html).toContain('не гарантированы');
  });

  it('starts standalone Cisco from Mac Sandbox without an imported VLESS profile', () => {
    const state: Partial<VpnState> = {
      macos: true,
      settings: { ...defaultVpnSettings(), experimental: true },
      appRoutes: [{ path: '/Applications/Work.app', route: 'cisco' }],
    };
    const off = render(true, false, false, state);
    expect(off).toContain('Запустить Sandbox');
    expect(off).not.toContain(t.needsProfile);
    expect(render(true, false, true, state)).toContain('Остановить Sandbox');
  });
  it('offers status and opening the native Cisco client, but not Windows isolation or credentials', () => {
    const html = render(true, false, false, {
      macos: true,
      ciscoInstalled: true,
      appRoutes: [{ path: '/Applications/Example.app', route: 'cisco' }],
    });
    expect(html).toContain('Проверить Cisco');
    expect(html).toContain(t.ciscoOpen);
    expect(html).toContain('Split Tunnel');
    expect(html).toContain('разрешённые Cisco');
    expect(html).toContain('с меткой Cisco');
    expect(html).not.toContain('Сервер Cisco');
    expect(html).not.toContain('Подключить Cisco');
    expect(html).not.toContain('Разрешать Cisco только выбранным программам');
    expect(html.match(/<button[^>]+aria-label="Kill Switch для всего Mac"[^>]*>/)?.[0]).toContain('disabled');
  });

  it('disables the Cisco route while the whole Mac kill switch is on', () => {
    const html = render(true, false, false, {
      macos: true,
      ciscoInstalled: true,
      settings: { ...defaultVpnSettings(), macKillSwitch: true },
      appRoutes: [{ path: '/Applications/Example.app', route: 'block' }],
    });
    expect(html.match(/<option[^>]+value="cisco"[^>]*>/)?.[0]).toContain('disabled');
  });

  it('offers Mac routes without Windows controls', () => {
    const html = render(true, false, false, {
      macos: true,
      appRoutes: [{ path: '/Applications/Example.app', route: 'block' }],
    });
    expect(html).toContain('Маршрут для Example.app');
    expect(html).toContain('Запретить');
    expect(html).not.toContain('.exe');
    expect(html).toContain('value="cisco"');
    expect(html).not.toContain(t.ciscoOpen);
    expect(html).not.toContain('value="zapret"');
    expect(html).toContain(t.macSandbox);
    expect(html).not.toContain(t.blockedTitle);
  });
});

describe('VpnPanel', () => {
  it('distinguishes tunnel policy from process selection', () => {
    expect(ciscoMode('Split Include')).toContain('только сети');
    expect(ciscoMode('Split Exclude')).toContain('кроме исключений');
    expect(ciscoMode('Drop All Traffic')).toContain('заблокирован');
    expect(ciscoMode('Tunnel All Traffic')).toContain('весь трафик');
    expect(ciscoMode()).toContain('неизвестен');
  });
  it('shows the system route and the external IP probes separately', () => {
    const markup = renderToStaticMarkup(
      <RouteResults
        report={{
          apps: [{ path: 'C:\\Test.exe', adapters: ['Ethernet 2'], count: 2 }],
          sites: [
            { host: 'example.org', adapter: 'Ethernet 2', address: '192.0.2.1' },
            { host: 'api.ipify.org', adapter: 'Wi-Fi', address: '192.0.2.2', publicIp: '203.0.113.1' },
          ],
        }}
      />,
    );
    expect(markup).toContain('192.0.2.1 → Ethernet 2</p>');
    expect(markup).toContain('192.0.2.2 → Wi-Fi · внешний IP 203.0.113.1');
    expect(markup).toContain('TUN');
  });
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

  it('exposes Cisco status and controls on both Windows screens', () => {
    expect(render(false)).toContain('Проверить Cisco');
    for (const sandbox of [true, false]) {
      const html = render(sandbox, false, false, { ciscoInstalled: true });
      expect(html).toContain(t.ciscoOpen);
      expect(html).toContain('Подключить Cisco');
      expect(html).toContain('Сервер Cisco');
      expect(html).toContain('Разрешать Cisco только выбранным программам');
      expect(html).toContain('Сначала сохраните назначение Cisco');
      expect(render(sandbox, false, false, { supported: false })).not.toContain(t.ciscoTitle);
    }
  });

  it('shows one scanner with saved routes and disables VLESS until a profile is selected', () => {
    const html = render(true, false, false, { appRoutes: [{ path: 'C:\\Apps\\Test.exe', route: 'direct' }] });
    expect(html.match(/type="search"/g)).toHaveLength(1);
    expect(html).toContain('Маршрут для Test.exe');
    expect(html).toContain('Проверить сайт и IP');
    expect(html).toContain('Показать TCP на плитках');
    expect(html).toContain('value="direct" selected=""');
    expect(html).toContain('value="vless" disabled=""');
    expect(html).toContain('По умолчанию');
    expect(html).toContain('value="cisco"');
    expect(html).toContain('value="zapret"');
    expect(html).not.toContain('Сохранить маршруты');
  });

  it('replaces one Windows path or resets it without mutating saved assignments', () => {
    const saved = [
      { path: 'C:/Apps/Test.exe', route: 'vless' as const },
      { path: 'C:/Other.exe', route: 'zapret' as const },
    ];
    const updated = assignRoute(saved, 'c:/apps/test.exe', 'cisco');
    expect(updated).toEqual([saved[1], { path: 'c:/apps/test.exe', route: 'cisco' }]);
    expect(assignRoute(updated, saved[0].path, '')).toEqual([saved[1]]);
    expect(saved[0].route).toBe('vless');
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
