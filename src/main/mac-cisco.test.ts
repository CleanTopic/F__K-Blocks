import { beforeEach, describe, expect, it, vi } from 'vitest';
import { macCiscoClient, macCiscoStatus } from './mac-cisco';

const { command, interfaces } = vi.hoisted(() => ({ command: vi.fn(), interfaces: vi.fn() }));
vi.mock('./vpn-backends', () => ({ runCommand: command }));
vi.mock('node:os', () => ({ networkInterfaces: interfaces }));

const stats = `  >> state: Connected
  Connection State:            Connected
  Tunnel Mode (IPv4):          Split Include
  Tunnel Mode (IPv6):          Drop All Traffic
  Management Connection State: Disconnected (user tunnel active)
  Client Address (IPv4):       10.1.2.3
  Client Address (IPv6):       Not Available
  Server Address:              198.51.100.1
  Network Status:              Network Access: Restricted`;
const assigned = [{ address: '10.1.2.3' }];

describe('macOS Cisco Secure Client', () => {
  beforeEach(() => {
    command.mockReset().mockResolvedValue({ code: 0, output: stats });
    interfaces.mockReturnValue({ utun4: assigned, utun7: [{ address: '198.51.100.1' }] });
  });

  it('reads only stats from the verified CLI and matches the client address, not the gateway', async () => {
    expect(await macCiscoStatus()).toEqual({
      installed: true,
      connected: true,
      adapter: 'utun4',
      addresses: ['10.1.2.3'],
      ipv4Mode: 'Split Include',
      ipv6Mode: 'Drop All Traffic',
      message: expect.stringContaining('ограниченном'),
    });
    expect(command.mock.calls).toEqual([
      [
        '/usr/bin/codesign',
        ['--verify', expect.stringContaining('DE8Y96K9QP'), '/opt/cisco/secureclient/bin/vpn'],
        5000,
      ],
      ['/opt/cisco/secureclient/bin/vpn', ['stats'], 5000, { LC_ALL: 'C' }],
    ]);
  });

  it('handles a verified legacy client with dual stack and equivalent IPv6 notation', async () => {
    command
      .mockResolvedValueOnce({ code: 1 })
      .mockResolvedValue({ code: 0, output: stats.replace('Not Available', '2001:0db8::1') });
    interfaces.mockReturnValue({ utun6: [...assigned, { address: '2001:db8::1' }] });
    expect(await macCiscoStatus()).toMatchObject({ connected: true, adapter: 'utun6' });
    expect(command.mock.calls.at(-1)?.[0]).toBe('/opt/cisco/anyconnect/bin/vpn');
  });

  it.each([{ en0: assigned }, { utun3: assigned, utun5: assigned }, { utun4: [{ address: '10.1.2.4' }] }])(
    'does not guess when no unique utun owns the address',
    async (adapters) => {
      interfaces.mockReturnValue(adapters);
      expect(await macCiscoStatus()).toMatchObject({ installed: true, connected: false, addresses: [] });
    },
  );

  it('rejects client addresses split across two interfaces', async () => {
    command.mockResolvedValue({ code: 0, output: stats.replace('Not Available', '2001:db8::1') });
    interfaces.mockReturnValue({ utun4: assigned, utun7: [{ address: '2001:db8::1' }] });
    expect((await macCiscoStatus()).connected).toBe(false);
  });

  it('does not trust partial output from a failed CLI', async () => {
    command.mockResolvedValueOnce({ code: 0 }).mockResolvedValue({ code: 1, output: stats });
    expect(await macCiscoStatus()).toMatchObject({ installed: true, connected: false, addresses: [] });
  });

  it('rejects a stale address after disconnect', async () => {
    command.mockResolvedValue({
      code: 0,
      output: stats.replace('Connection State:            Connected', 'Connection State: Disconnected'),
    });
    expect((await macCiscoStatus()).connected).toBe(false);
  });

  it('does not open or query an unsigned client', async () => {
    command.mockResolvedValue({ code: 1, output: '' });
    expect(await macCiscoClient.installed()).toBe(false);
    expect(await macCiscoClient.open()).toBe(false);
    expect((await macCiscoStatus()).installed).toBe(false);
    expect(command.mock.calls.every(([file]) => file === '/usr/bin/codesign')).toBe(true);
  });

  it('opens the verified app without passing a gateway or credentials', async () => {
    expect(await macCiscoClient.open()).toBe(true);
    expect(command.mock.calls.at(-1)).toEqual(['/usr/bin/open', ['/Applications/Cisco/Cisco Secure Client.app'], 5000]);
  });
});
