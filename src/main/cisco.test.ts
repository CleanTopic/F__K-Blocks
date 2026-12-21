import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ciscoAction, ciscoGateway, ciscoResult } from './cisco';
import { runCommand } from './vpn-backends';

vi.mock('./vpn-backends', () => ({ runCommand: vi.fn() }));
vi.mock('node:fs/promises', () => ({ stat: async () => ({ isFile: () => true }) }));

it('passes only gateway data to a fixed command and leaves authentication to Cisco', async () => {
  const root = path.resolve('Programs');
  vi.stubEnv('ProgramFiles(x86)', root);
  vi.stubEnv('SystemRoot', path.resolve('Windows'));
  try {
    const run = vi.mocked(runCommand).mockResolvedValue({ code: 0, output: '' });
    await expect(ciscoAction('connect', 'vpn.example.org')).resolves.toMatchObject({ connected: false });
    await expect(ciscoAction('disconnect')).resolves.toMatchObject({ connected: false });
    const [connect, disconnect] = run.mock.calls;
    expect(connect[3]).toEqual({
      FKB_CISCO: path.join(root, 'Cisco', 'Cisco Secure Client', 'vpncli.exe'),
      FKB_CISCO_ACTION: 'connect',
      FKB_CISCO_POLICY: 'no',
      FKB_CISCO_GATEWAY: 'vpn.example.org',
    });
    expect(disconnect[1]).toEqual(connect[1]);
    expect(disconnect[3]).toMatchObject({ FKB_CISCO_ACTION: 'disconnect', FKB_CISCO_GATEWAY: '' });
    await expect(ciscoAction('connect', 'vpn & cmd')).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
  }
});

describe('Cisco gateway', () => {
  it('accepts a DNS name or IPv4, optional port and group', () => {
    expect(ciscoGateway(' https://vpn.example.org:443/team-1 ')).toBe('vpn.example.org:443/team-1');
    expect(ciscoGateway('192.0.2.1/')).toBe('192.0.2.1');
    expect(ciscoGateway('office')).toBe('office');
  });

  it.each([
    undefined,
    '',
    '-s',
    'vpn -s',
    'http://vpn',
    'user:pw@vpn',
    'vpn:65536',
    'vpn:0',
    'vpn;echo',
    'vpn/group&cmd',
    'vpn\ndisconnect',
    'vpn..test',
    '999.1.1.1',
    'vpn/group?secret=1',
  ])('rejects %s', (host) => {
    expect(() => ciscoGateway(host)).toThrow();
  });
});

describe('Cisco tunnel status', () => {
  const active = JSON.stringify({ adapter: 'Ethernet 2', addresses: ['10.0.0.4', 'fe80::123%7', 'fd00::1'] });
  it('reports the gateway policy for each address family', () => {
    const modes = { ipv4Mode: 'Split Include', ipv6Mode: 'Drop All Traffic' };
    expect(ciscoResult(0, JSON.stringify({ ...JSON.parse(active), ...modes }))).toMatchObject(modes);
  });
  it('only exposes usable tunnel addresses', () => {
    expect(ciscoResult(0, active)).toEqual({
      installed: true,
      connected: true,
      adapter: 'Ethernet 2',
      addresses: ['10.0.0.4', 'fd00::1'],
    });
  });

  it('fails closed on signature, command, parsing or adapter errors', () => {
    for (const code of [1, 10, 11, 12]) {
      expect(ciscoResult(code, active)).toMatchObject({ connected: false, addresses: [] });
    }
    for (const output of [
      '',
      'bad json',
      '{}',
      JSON.stringify({ adapter: 'VPN', addresses: ['127.0.0.1', '169.254.1.1', '::1', 'bad'] }),
    ]) {
      expect(ciscoResult(0, output)).toMatchObject({ connected: false, addresses: [] });
    }
  });
});
