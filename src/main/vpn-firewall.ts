import { createHash } from 'node:crypto';
import { appKey, normalizeAppPath } from '../shared/vpn';

/** Runs `netsh` with the given arguments (no shell); rejects when it exits non-zero. */
export type NetshRunner = (args: string[]) => Promise<void>;

/** The paths whose rules this app has added and not yet removed, so a crash does not leave them behind. */
export interface FirewallJournal {
  load(): Promise<string[]>;
  save(paths: string[]): Promise<void>;
}

/** Deterministic rule name per program; contains no spaces so it needs no quoting. */
export const firewallRuleName = (appPath: string): string =>
  `FKB-VPN-Block-${createHash('sha256').update(appKey(appPath)).digest('hex').slice(0, 16)}`;

export function addRuleArgs(appPath: string, direction: 'in' | 'out'): string[] {
  const checked = normalizeAppPath(appPath);
  if (!checked.ok) throw new TypeError('Недопустимый путь к программе.');
  return [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    `name=${firewallRuleName(checked.path)}`,
    `dir=${direction}`,
    'action=block',
    `program=${checked.path}`,
    'enable=yes',
    'profile=any',
  ];
}

export const deleteRuleArgs = (appPath: string): string[] => [
  'advfirewall',
  'firewall',
  'delete',
  'rule',
  `name=${firewallRuleName(appPath)}`,
];

/**
 * Windows Firewall "block" rules for programs the user denied the network. Unlike the VPN engine rule these hold
 * even if the engine dies, but they are removed again on disconnect and at exit (they exist only while the VPN is on).
 */
export class VpnFirewall {
  private applied: string[] = [];

  constructor(
    private readonly run: NetshRunner,
    private readonly journal: FirewallJournal,
  ) {}

  /** Replaces the current rules with rules for exactly `paths`. Rolls back if one rule cannot be added. */
  async apply(paths: readonly string[]): Promise<void> {
    await this.clear();
    const added: string[] = [];
    try {
      for (const appPath of paths) {
        // Journal first: if `in` fails or the app dies between the two rules, `clear` still finds the `out` rule.
        added.push(appPath);
        this.applied = [...added];
        await this.journal.save(this.applied);
        await this.run(addRuleArgs(appPath, 'out'));
        await this.run(addRuleArgs(appPath, 'in'));
      }
    } catch (error) {
      await this.clear();
      throw error;
    }
  }

  /** Removes every rule added by this app, including leftovers recorded by an earlier run. */
  async clear(): Promise<void> {
    const paths = [...new Set([...this.applied, ...(await this.journal.load().catch(() => []))])];
    const failed: string[] = [];
    for (const appPath of paths) {
      try {
        await this.run(deleteRuleArgs(appPath));
      } catch {
        failed.push(appPath);
      }
    }
    this.applied = failed;
    await this.journal.save(failed).catch(() => undefined);
    if (failed.length) throw new Error('Не удалось убрать часть правил брандмауэра.');
  }
}
