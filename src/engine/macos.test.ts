import { mkdtemp, mkdir, writeFile, rm, symlink, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAC_PROXY_PORT, inspectMac, macStrategies } from './macos';

describe('macOS tpws strategies', () => {
  it('orders split+disorder profiles before the plain TLS record splits', () => {
    expect(MAC_PROXY_PORT).toBe(19876);
    const strategies = macStrategies();
    expect(strategies[0]).toMatchObject({
      id: 'mac-split-midsld-disorder',
      args: ['--split-pos=midsld', '--disorder'],
    });
    expect(strategies.slice(-4).map(({ id, args }) => [id, args])).toEqual([
      ['mac-tlsrec-midsld', ['--tlsrec=midsld']],
      ['mac-tlsrec-1', ['--tlsrec=host+1']],
      ['mac-tlsrec-3', ['--tlsrec=host+3']],
      ['mac-tlsrec-5', ['--tlsrec=host+5']],
    ]);
  });

  it('has unique ids and only arguments tpws accepts without a hostlist or listener of their own', () => {
    const strategies = macStrategies();
    expect(new Set(strategies.map(({ id }) => id)).size).toBe(strategies.length);
    for (const { args } of strategies)
      for (const arg of args) expect(arg).toMatch(/^--(split-pos|disorder|oob|tlsrec)(=[a-z0-9+,-]+)?$/);
  });
});

it.skipIf(process.platform === 'win32')(
  'accepts only a bundled executable and rejects missing or linked tpws',
  async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'mac-engine-'));
    const dir = path.join(base, 'macos');
    const exe = path.join(dir, 'tpws');
    try {
      expect((await inspectMac(base)).status).toBe('failed');
      await mkdir(dir);
      await writeFile(exe, 'fixture', { mode: 0o600 });
      expect((await inspectMac(base)).status).toBe('failed');
      await chmod(exe, 0o700);
      expect(await inspectMac(base)).toMatchObject({
        status: 'ready',
        installation: { macProxyPort: MAC_PROXY_PORT, winws2Path: null },
        luaInitArgs: [],
      });
      await rm(exe);
      await writeFile(path.join(base, 'other'), 'outside', { mode: 0o700 });
      await symlink(path.join(base, 'other'), exe);
      expect((await inspectMac(base)).status).toBe('failed');
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  },
);
