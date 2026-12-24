import { describe, expect, it, vi } from 'vitest';
import {
  APPLY_SCRIPT,
  buildKillSwitchPlan,
  CLEAR_DNS_SCRIPT,
  CLEAR_SCRIPT,
  CLOSE_SCRIPT,
  KILLSWITCH_GROUP,
  powerShellArgs,
  QUERY_SCRIPT,
  VpnKillSwitch,
  type ScriptRunner,
} from './vpn-killswitch';

const TUN = ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'];

describe('kill switch plan', () => {
  it('keeps Cisco rules separate and covers private destinations', async () => {
    const run = vi.fn<ScriptRunner>(async () => ({ code: 0, output: '' }));
    const guard = new VpnKillSwitch(run, 'FKB-Cisco-Only');
    await guard.apply(['C:\\work.exe'], ['10.0.0.2']);
    await guard.clear();
    for (const [script] of run.mock.calls) {
      expect(script).toContain('FKB-Cisco-Only');
      expect(script).not.toContain(KILLSWITCH_GROUP);
    }
    expect(run.mock.calls[0][1]).toMatchObject({
      group: 'FKB-Cisco-Only',
      remote4: ['0.0.0.0-126.255.255.255', '128.0.0.0-255.255.255.255'],
    });
  });
  it('blocks every source address except the tunnel and every target outside the local networks', () => {
    const plan = buildKillSwitchPlan(['C:\\Apps\\Chat.exe'], TUN);
    expect(plan.group).toBe(KILLSWITCH_GROUP);
    expect(plan.local4).toEqual(['0.0.0.0-172.19.0.0', '172.19.0.2-255.255.255.255']);
    expect(plan.remote4).toEqual([
      '0.0.0.0-9.255.255.255',
      '11.0.0.0-126.255.255.255',
      '128.0.0.0-169.253.255.255',
      '169.255.0.0-172.15.255.255',
      '172.32.0.0-192.167.255.255',
      '192.169.0.0-223.255.255.255',
      '240.0.0.0-255.255.255.254',
    ]);
    expect(plan.local6).toHaveLength(2);
    expect(plan.remote6[0]).toBe('0:0:0:0:0:0:0:0-0:0:0:0:0:0:0:0');
  });

  it('blocks all IPv6 when the tunnel has no IPv6 address (AmneziaWG with an IPv4-only config)', () => {
    const plan = buildKillSwitchPlan(['C:\\Apps\\Chat.exe'], ['10.8.1.2/32']);
    expect(plan.local4).toEqual(['0.0.0.0-10.8.1.1', '10.8.1.3-255.255.255.255']);
    expect(plan.local6).toEqual(['0:0:0:0:0:0:0:0-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff']);
  });

  it('does not depend on which adapters exist: nothing in the plan names an interface', () => {
    expect(Object.keys(buildKillSwitchPlan(['C:\\a.exe'], TUN)).sort()).toEqual(
      [
        'dnsPorts',
        'dnsRemote4',
        'dnsRemote6',
        'group',
        'local4',
        'local6',
        'programs',
        'remote4',
        'remote6',
        'strictDns',
      ].sort(),
    );
    expect(APPLY_SCRIPT).not.toMatch(/Interface/i);
  });

  it('drops duplicates that differ only in case and refuses an empty or invalid list', () => {
    expect(buildKillSwitchPlan(['C:\\Apps\\Chat.exe', 'c:\\apps\\chat.EXE'], TUN).programs).toEqual([
      'C:\\Apps\\Chat.exe',
    ]);
    expect(() => buildKillSwitchPlan([], TUN)).toThrow();
    for (const evil of [
      'notepad.exe',
      '\\\\server\\share\\a.exe',
      'C:\\a\\..\\b.exe',
      'C:\\a"; calc; ".exe',
      'C:\\a*.exe',
    ])
      expect(() => buildKillSwitchPlan([evil], TUN)).toThrow();
  });
});

describe('kill switch commands', () => {
  const runner = (code: number | null = 0, output = '') => vi.fn<ScriptRunner>(async () => ({ code, output }));

  it('passes the plan as data and never builds script text from it', async () => {
    const run = runner();
    const spaced = "C:\\Program Files\\My App\\it`s $(calc) 'q'.exe";
    await new VpnKillSwitch(run).apply([spaced], TUN);
    const [script, plan] = run.mock.calls[0];
    expect(script).toBe(APPLY_SCRIPT);
    expect(plan?.programs).toEqual([spaced]);
    expect(script).not.toContain('calc');
    // Round trip through the environment variable: JSON keeps the path byte for byte.
    expect(JSON.parse(JSON.stringify(plan)).programs).toEqual([spaced]);
  });

  it('runs PowerShell with fixed arguments: the script is only ever one encoded constant', () => {
    for (const script of [APPLY_SCRIPT, CLEAR_SCRIPT, CLEAR_DNS_SCRIPT, QUERY_SCRIPT, CLOSE_SCRIPT]) {
      const args = powerShellArgs(script);
      expect(args.slice(0, 5)).toEqual([
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
      ]);
      expect(args).toHaveLength(6);
      expect(Buffer.from(args[5], 'base64').toString('utf16le')).toBe(script);
    }
  });

  it('only requests a graceful close of matching user windows, without changing rules', async () => {
    const run = runner();
    const killSwitch = new VpnKillSwitch(run);
    await expect(killSwitch.requestClose(['*.exe'])).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    const path = 'C:\\Apps\\$(calc).exe';
    await killSwitch.requestClose([path, path.toUpperCase()]);
    expect(run).toHaveBeenCalledWith(
      CLOSE_SCRIPT,
      expect.objectContaining({ programs: [path], self: process.execPath }),
    );
    expect(CLOSE_SCRIPT).toContain('CloseMainWindow()');
    expect(CLOSE_SCRIPT).toContain('$targets.Contains($p.MainModule.FileName)');
    expect(CLOSE_SCRIPT).toContain('$p.SessionId -ne $session');
    expect(CLOSE_SCRIPT).toContain('$owner.Sid -ne $sid');
    expect(CLOSE_SCRIPT).not.toMatch(/calc|Stop-Process|taskkill|\.Kill\(|NetFirewallRule/i);
  });

  it('creates rules for both address families before it removes the old ones, in one group', () => {
    // two per program, and four more (UDP and TCP, both families) only when strict DNS asks for them
    expect(APPLY_SCRIPT.match(/New-NetFirewallRule/g)).toHaveLength(2 + 2);
    expect(APPLY_SCRIPT).toContain('-Group $c.group');
    expect(APPLY_SCRIPT).toContain('-Direction Outbound -Action Block');
    expect(APPLY_SCRIPT.indexOf('New-NetFirewallRule')).toBeLessThan(APPLY_SCRIPT.indexOf('Remove-NetFirewallRule'));
    expect(CLEAR_SCRIPT).toContain(`-Group '${KILLSWITCH_GROUP}'`);
    expect(CLEAR_SCRIPT).not.toMatch(/Get-NetFirewallRule\s*\|/);
  });

  it('refuses to claim protection when Windows Firewall is switched off', async () => {
    await expect(new VpnKillSwitch(runner(3, 'firewall-off')).apply(['C:\\a.exe'], TUN)).rejects.toThrow('выключен');
  });

  it('checks effective policy and both families before replacing the previous group', async () => {
    expect(APPLY_SCRIPT).toContain('Get-NetFirewallProfile -PolicyStore ActiveStore');
    expect(APPLY_SCRIPT).toContain('AllowLocalFirewallRules');
    expect(APPLY_SCRIPT).toContain('Get-NetFirewallRule -PolicyStore ActiveStore');
    expect(APPLY_SCRIPT.indexOf('$active.Count -ne 2 * $i')).toBeLessThan(APPLY_SCRIPT.indexOf('$old | Remove'));
    expect(APPLY_SCRIPT).toContain('Get-SandboxRules | Where-Object { $_.Name -like "$prefix-*" } | Remove');
    expect(CLEAR_SCRIPT).not.toContain('SilentlyContinue');
    await expect(new VpnKillSwitch(runner(4, 'policy-blocked')).apply(['C:\\a.exe'], TUN)).rejects.toThrow(
      'Политика Windows',
    );
  });

  it('turns script failures into errors, and reads the rule state', async () => {
    await expect(new VpnKillSwitch(runner(1)).apply(['C:\\a.exe'], TUN)).rejects.toThrow();
    await expect(new VpnKillSwitch(runner(1)).clear()).rejects.toThrow();
    await expect(new VpnKillSwitch(runner(0)).clear()).resolves.toBeUndefined();
    expect(await new VpnKillSwitch(runner(0, 'present')).isActive()).toBe(true);
    expect(await new VpnKillSwitch(runner(0, 'absent')).isActive()).toBe(false);
    expect(await new VpnKillSwitch(runner(1, 'present')).isActive()).toBe(false);
  });
});

describe('strict DNS rules', () => {
  const runner = () => vi.fn<ScriptRunner>(async () => ({ code: 0, output: '' }));

  it('is off in the plan unless asked for, and then closes the DNS ports to everything outside the tunnel', () => {
    expect(buildKillSwitchPlan(['C:\\a.exe'], TUN).strictDns).toBe(false);
    const plan = buildKillSwitchPlan(['C:\\a.exe'], TUN, true);
    expect(plan.strictDns).toBe(true);
    expect(plan.dnsPorts).toEqual(['53', '853']);
    // everything but loopback: a router's address is as good a leak as the provider's
    expect(plan.dnsRemote4).toEqual(['0.0.0.0-126.255.255.255', '128.0.0.0-255.255.255.255']);
    expect(plan.dnsRemote6).toHaveLength(2);
    // the source is checked the same way as for the programs: only the tunnel's own address may send a query
    expect(plan.local4).toEqual(['0.0.0.0-172.19.0.0', '172.19.0.2-255.255.255.255']);
    expect(plan.local6).toHaveLength(2);
  });

  it('closes the DNS ports for every program, not just the selected ones, in the same group as the other rules', () => {
    const dnsRules = APPLY_SCRIPT.split('\n').filter((line) => line.includes('-RemotePort'));
    expect(dnsRules).toHaveLength(2);
    for (const line of dnsRules) {
      expect(line).toContain('-Group $c.group');
      expect(line).toContain('-Direction Outbound -Action Block');
      expect(line).toContain('-RemotePort $c.dnsPorts');
      expect(line).toContain('-LocalAddress');
      expect(line).not.toContain('-Program');
    }
    expect(APPLY_SCRIPT).toContain('if ($c.strictDns)');
    expect(APPLY_SCRIPT).toContain("foreach ($proto in 'UDP', 'TCP')");
    // the check that every rule is active counts the DNS rules too, so a half-made set is rolled back
    expect(APPLY_SCRIPT).toContain('$expected += 2');
    expect(APPLY_SCRIPT).toContain('$active.Count -ne $expected');
  });

  it('clears only generated DNS rules in the VPN group and verifies removal', async () => {
    const run = runner();
    await new VpnKillSwitch(run, 'FKB-Cisco-Only').clearDns();
    expect(run).not.toHaveBeenCalled();
    await new VpnKillSwitch(run).clearDns();
    expect(run).toHaveBeenCalledWith(CLEAR_DNS_SCRIPT);
    expect(CLEAR_DNS_SCRIPT).toContain(`Get-NetFirewallRule -Group '${KILLSWITCH_GROUP}' -ErrorAction Stop`);
    expect(CLEAR_DNS_SCRIPT).toContain('$dns | Remove-NetFirewallRule -ErrorAction Stop');
    expect(CLEAR_DNS_SCRIPT).toContain('if (Get-SandboxDnsRules) { throw');
    expect(CLEAR_DNS_SCRIPT).not.toContain('Get-SandboxRules | Remove-NetFirewallRule');
    const name = new RegExp(CLEAR_DNS_SCRIPT.match(/Name -match '([^']+)'/)![1], 'i');
    const prefix = 'FKB-d40867b7-08e0-47ac-afb4-f904867ba2d1';
    for (const family of [4, 6]) {
      for (const proto of ['UDP', 'TCP']) expect(name.test(`${prefix}-dns-${proto}-v${family}`)).toBe(true);
      expect(name.test(`${prefix}-1-v${family}`)).toBe(false);
    }
    expect(name.test('FKB-other-dns-UDP-v4')).toBe(false);
    expect(name.test(`${prefix}-dns-TCP-v6-other`)).toBe(false);
  });

  it('reports DNS cleanup failures without falling back to a full clear', async () => {
    const run = runner().mockResolvedValue({ code: 1, output: '' });
    await expect(new VpnKillSwitch(run).clearDns()).rejects.toThrow('DNS');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(CLEAR_DNS_SCRIPT);
  });

  it('is removed together with the rest: one group, one clear', () => {
    expect(CLEAR_SCRIPT).toContain(`-Group '${KILLSWITCH_GROUP}'`);
    expect(QUERY_SCRIPT).toContain(`-Group '${KILLSWITCH_GROUP}'`);
  });

  it('is passed to the script as data and only for the VLESS group', async () => {
    const run = runner();
    await new VpnKillSwitch(run).apply(['C:\\a.exe'], TUN, { strictDns: true });
    await new VpnKillSwitch(run).apply(['C:\\a.exe'], TUN);
    await new VpnKillSwitch(run, 'FKB-Cisco-Only').apply(['C:\\a.exe'], ['10.0.0.2'], { strictDns: true });
    expect(run.mock.calls.map(([, plan]) => (plan as { strictDns: boolean }).strictDns)).toEqual([true, false, false]);
  });
});
