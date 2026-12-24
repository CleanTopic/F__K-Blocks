import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  macKillSwitchEmergencyRelease,
  macKillSwitchRelease,
  macKillSwitchRules,
  macKillSwitchScript,
} from './mac-kill-switch';

describe('Mac full tunnel filter', () => {
  it('accepts only numeric endpoints and system tunnel names', () => {
    for (const bad of ['example.com', '1.2.3.4\npass all', 'fe80::1%lo0', '$(hostname)'])
      expect(() => macKillSwitchScript(bad, 443)).toThrow();
    for (const port of [0, -1, 443.5, 65536]) expect(() => macKillSwitchScript('127.0.0.1', port)).toThrow();
    expect(() => macKillSwitchRules('127.0.0.1', 443, 'en0')).toThrow();
    const before = macKillSwitchRules('192.0.2.1', 443);
    expect(before).not.toContain('utun');
    expect(before).toContain('port = 443 user root');
    expect(before).toContain('block drop out quick on ! lo0 all');
    const after = macKillSwitchRules('192.0.2.1', 443, 'utun9');
    expect(after).toContain('on utun9 inet from 172.19.0.1');
    expect(after).toContain('on utun9 inet6 from fdfe:dcba:9876::1');
    expect(after.endsWith(before)).toBe(true);
  });

  it.runIf(process.platform === 'darwin')('passes the native PF parser in dry-run mode', () => {
    for (const host of ['192.0.2.1', '2001:db8::1'])
      for (const tun of [undefined, 'utun0'])
        execFileSync('/sbin/pfctl', ['-n', '-a', 'com.apple/001.fkb-vpn', '-f', '-'], {
          input: macKillSwitchRules(host, 443, tun),
          stdio: 'pipe',
        });
  });

  it.runIf(process.platform !== 'win32')(
    'simulates startup, failure rollback, disconnect and orphan recovery without privileges',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'fkb-pf-'));
      const script = `
fakepf(){
  case "$*" in -a*-sr) return 0;; esac
  echo "$*"
  case "$*" in
   -sr) echo 'anchor "com.apple/*" all';;
   -E) [ "$MODE" != failed ] || return 1; if [ "$MODE" = crash ]; then echo 'Token: 1234'; else echo 'Token : 1234'; fi;;
   *-sr) return 0;;
   *"-f -") /bin/cat;;
  esac
}
fakeif(){
  if [ -f enable ]; then echo "utun4: flags"; echo "  inet 172.19.0.1 --> 172.19.0.1"; fi
}
finish(){
${macKillSwitchRelease}
}
if [ "$MODE" = recover ]; then
${macKillSwitchEmergencyRelease}
exit $?
fi
STOP=stop
${macKillSwitchScript('192.0.2.1', 443)}
touch enable
fkb_allow_tun "$$" || exit 1
if [ "$MODE" = crash ]; then exit 2; fi
finish
`
        .replaceAll('/sbin/pfctl', 'fakepf')
        .replaceAll('/sbin/ifconfig', 'fakeif')
        .replaceAll('/var/run/fkb-kill-switch', './lock');
      const run = (mode: string) =>
        spawnSync('/bin/sh', ['-c', script], {
          cwd: root,
          env: { MODE: mode, PATH: '/usr/bin:/bin' },
          encoding: 'utf8',
        });
      try {
        const fail = run('failed');
        expect(fail.status, fail.stderr).toBe(74);
        expect(fail.stdout).toContain('-a com.apple/001.fkb-vpn -F rules');
        expect(fail.stdout).not.toContain('-X');
        expect(existsSync(join(root, 'lock'))).toBe(false);
        const success = run('success');
        expect(success.status, success.stderr).toBe(0);
        expect(success.stdout).toContain('on utun4 inet');
        expect(success.stdout).toContain('fkb-supervisor: protected');
        expect(success.stdout).toContain('-X 1234');
        rmSync(join(root, 'enable'));
        expect(run('crash').status).toBe(2);
        expect(existsSync(join(root, 'lock'))).toBe(true);
        const recover = run('recover');
        expect(recover.stdout).toContain('-X 1234');
        expect(recover.status, recover.stderr).toBe(0);
        expect(existsSync(join(root, 'lock'))).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
