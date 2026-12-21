import { execFileSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { CiscoIsolation, helperScript } from './cisco-isolation';
import { powerShellArgs } from './vpn-killswitch';

const online = { connected: true, installed: true, adapter: 'Cisco VPN', addresses: ['10.0.0.2'] };
const file = 'C:\\test.exe';
it('requires a connected adapter and a nonempty selection, removes the dynamic filter on reset', async () => {
  const handle = { stop: vi.fn(), alive: () => true };
  const start = vi.fn(async () => handle);
  const filter = new CiscoIsolation(start);
  expect((await filter.apply({ ...online, connected: false }, [file])).enabled).toBe(false);
  expect(start).not.toHaveBeenCalled();
  expect(await filter.apply(online, [file])).toMatchObject({ enabled: true, active: true });
  await filter.apply(online, [file]);
  expect(start).toHaveBeenCalledTimes(1);
  expect((await filter.apply(online, [])).active).toBe(false);
  expect(handle.stop).toHaveBeenCalledOnce();
});
it('keeps the previous filters on a failed replacement and reports the failure', async () => {
  const old = { stop: vi.fn(), alive: () => true };
  const start = vi.fn(async () => old);
  const filter = new CiscoIsolation(start);
  await filter.apply(online, [file]);
  start.mockRejectedValueOnce(new Error());
  expect(await filter.apply(online, ['new.exe'])).toMatchObject({
    enabled: true,
    active: false,
    message: expect.any(String),
  });
  expect(old.stop).not.toHaveBeenCalled();
  filter.stop();
  expect(old.stop).toHaveBeenCalledOnce();
});
it('keeps the encoded helper below the Windows command line limit', () => {
  expect(powerShellArgs(helperScript).join(' ').length).toBeLessThan(32000);
});
it.runIf(process.platform === 'win32' && process.arch === 'x64')(
  'checks the native layout and Windows app identifiers without changing any network filters',
  () => {
    const shell = path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const adapter = Object.keys(networkInterfaces())[0];
    // Only the hosted packaging job exercises WFP registration. Never commit a test transaction.
    const verify = process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_JOB === 'package-windows';
    const script = helperScript.replace('$false,$false)', verify ? '$true,$true)' : '$true,$false)');
    expect(script).toContain('$inputData.files,$true,');
    const input = JSON.stringify({ adapter, files: [shell] }).replace(
      /[^\x20-\x7e]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
    );
    const output = execFileSync(shell, powerShellArgs(script + '\nWrite-Output "validated"'), {
      input: input + '\n',
      timeout: 15000,
      windowsHide: true,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    expect(output).toContain('validated');
  },
  20000,
);
