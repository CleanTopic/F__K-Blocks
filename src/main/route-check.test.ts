import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { get } from 'node:https';
import { routeCheck } from './route-check';
import { runCommand } from './vpn-backends';

vi.mock('./vpn-backends', () => ({ runCommand: vi.fn() }));
vi.mock('node:https', () => ({ get: vi.fn() }));
const run = vi.mocked(runCommand);
const chat = String.raw`C:\Program Files\WindowsApps\OpenAI.Codex_1\app\ChatGPT.exe`;
const connections = [
  { path: chat, adapters: ['LAN'], count: 2 },
  { path: chat.replace('ChatGPT.exe', 'resources\\codex.exe'), adapters: ['LAN', 'VPN'], count: 3 },
  { path: 'C:\\private.exe', adapters: ['LAN'], count: 10 },
];
beforeEach(() => vi.stubEnv('SystemRoot', 'C:\\Windows'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it('limits the report to known paths and counts ChatGPT helper connections without any HTTPS requests', async () => {
  run.mockResolvedValue({ code: 0, output: JSON.stringify({ connections, sites: [], interfaces: {} }) });
  expect(await routeCheck([chat])).toEqual({ apps: [{ path: chat, count: 5, adapters: ['LAN', 'VPN'] }], sites: [] });
  expect(get).not.toHaveBeenCalled();
  expect(run.mock.calls[0][3]).toEqual({ FKB_CHECK_SITE: '' });
});

it.each([
  'https://secret@a.example',
  'a.example/path',
  'a.test?key=1',
  'x;ls.com',
  '127.0.0.1',
  'a..test',
  'a.com:443',
])('rejects invalid input %s before starting any checks', async (name) => {
  expect((await routeCheck([], name)).message).toContain('домен');
  expect(get).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it('uses DNS only for the supplied host and looks up the actual local adapter of each fixed IP probe', async () => {
  const site = { host: 'test.example', address: '192.0.2.1', adapter: 'LAN' };
  run.mockResolvedValue({
    code: 0,
    output: JSON.stringify({ connections, sites: [site], interfaces: { '192.0.2.5': 'VPN' } }),
  });
  vi.mocked(get).mockImplementation(((options: { hostname: string }, callback: (r: unknown) => void) => {
    const response = Object.assign(new EventEmitter(), {
      statusCode: 200,
      socket: { localAddress: '192.0.2.5', remoteAddress: '203.0.113.1' },
      setEncoding: vi.fn(),
    });
    callback(response);
    response.emit('data', options.hostname === 'api.ipify.org' ? '198.51.100.1\n' : 'bad response');
    response.emit('end');
    return new EventEmitter();
  }) as unknown as typeof get);
  const report = await routeCheck([], 'https://TEST.example/');
  expect(run.mock.calls[0][3]).toEqual({ FKB_CHECK_SITE: 'test.example' });
  expect(get).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenNthCalledWith(1, expect.objectContaining({ hostname: 'api.ipify.org' }), expect.any(Function));
  expect(get).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ hostname: 'checkip.amazonaws.com' }),
    expect.any(Function),
  );
  expect(report.sites).toEqual([
    site,
    { host: 'api.ipify.org', adapter: 'VPN', publicIp: '198.51.100.1', address: '203.0.113.1' },
  ]);
  expect(report.message).toContain('checkip.amazonaws.com');
});
