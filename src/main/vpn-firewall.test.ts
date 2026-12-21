import { describe, expect, it } from 'vitest';
import { addRuleArgs, deleteRuleArgs, firewallRuleName, VpnFirewall } from './vpn-firewall';

const A = 'C:\\Program Files\\App One\\app.exe';
const B = 'D:\\Games\\b.exe';

function harness(failOn?: (args: string[]) => boolean) {
  const calls: string[][] = [];
  let saved: string[] = [];
  const firewall = new VpnFirewall(
    async (args) => {
      calls.push(args);
      if (failOn?.(args)) throw new Error('netsh failed');
    },
    {
      load: async () => [...saved],
      save: async (paths) => {
        saved = [...paths];
      },
    },
  );
  return { firewall, calls, saved: () => saved };
}

describe('firewall rule arguments', () => {
  it('builds argument arrays without a shell and with a stable space-free name', () => {
    const args = addRuleArgs(A, 'out');
    expect(args).toEqual([
      'advfirewall',
      'firewall',
      'add',
      'rule',
      `name=${firewallRuleName(A)}`,
      'dir=out',
      'action=block',
      `program=${A}`,
      'enable=yes',
      'profile=any',
    ]);
    expect(firewallRuleName(A)).toMatch(/^FKB-VPN-Block-[0-9a-f]{16}$/);
    expect(firewallRuleName(A)).toBe(firewallRuleName(A.toUpperCase()));
    expect(deleteRuleArgs(A)).toContain(`name=${firewallRuleName(A)}`);
  });

  it('refuses paths that are not plain local .exe paths', () => {
    expect(() => addRuleArgs('C:\\x.exe" action=allow', 'out')).toThrow();
    expect(() => addRuleArgs('\\\\server\\share\\x.exe', 'out')).toThrow();
    expect(() => addRuleArgs('x.exe', 'out')).toThrow();
  });
});

describe('VpnFirewall', () => {
  it('adds an outbound and an inbound rule per program and journals them', async () => {
    const { firewall, calls, saved } = harness();
    await firewall.apply([A, B]);
    const adds = calls.filter((args) => args[2] === 'add');
    expect(adds).toHaveLength(4);
    expect(saved()).toEqual([A, B]);
  });

  it('removes the rules and empties the journal on clear', async () => {
    const { firewall, calls, saved } = harness();
    await firewall.apply([A]);
    calls.length = 0;
    await firewall.clear();
    expect(calls.map((args) => args[2])).toEqual(['delete']);
    expect(saved()).toEqual([]);
  });

  it('removes leftovers of an earlier run found in the journal', async () => {
    const { firewall, calls } = harness();
    await firewall.apply([A]);
    const second = new VpnFirewall(async (args) => void calls.push(args), {
      load: async () => [A],
      save: async () => undefined,
    });
    calls.length = 0;
    await second.clear();
    expect(calls).toEqual([deleteRuleArgs(A)]);
  });

  it('rolls back everything when one rule cannot be added', async () => {
    const { firewall, calls, saved } = harness((args) => args[2] === 'add' && args.includes(`program=${B}`));
    await expect(firewall.apply([A, B])).rejects.toThrow('netsh failed');
    expect(calls.some((args) => args[2] === 'delete' && args.includes(`name=${firewallRuleName(A)}`))).toBe(true);
    expect(saved()).toEqual([]);
  });

  it('removes the outbound rule when the inbound rule cannot be added', async () => {
    const { firewall, calls, saved } = harness((args) => args[2] === 'add' && args.includes('dir=in'));
    await expect(firewall.apply([A])).rejects.toThrow('netsh failed');
    expect(calls.some((args) => args[2] === 'delete' && args.includes(`name=${firewallRuleName(A)}`))).toBe(true);
    expect(saved()).toEqual([]);
  });

  it('journals a program before its first rule is added, so a crash leaves it findable', async () => {
    let saved: string[] = [];
    const firewall = new VpnFirewall(
      async (args) => {
        if (args[2] === 'add') expect(saved).toEqual([A]);
      },
      {
        load: async () => [...saved],
        save: async (paths) => {
          saved = [...paths];
        },
      },
    );
    await firewall.apply([A]);
  });

  it('reports a failed removal and keeps the path journaled for the next attempt', async () => {
    const { firewall, saved } = harness((args) => args[2] === 'delete');
    await firewall.apply([A]);
    await expect(firewall.clear()).rejects.toThrow();
    expect(saved()).toEqual([A]);
  });
});
