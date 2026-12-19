import { isDecisiveProbe } from '../shared/availability';
import type { ProbeReport } from '../shared/contracts';
import type { ServicePlan } from '../shared/service-plan';
import type { DomainMemory } from './domain-memory';

export const DOMAIN_STRATEGIES = ['ALT8', 'ALT11', 'preset2', 'general', 'general + ip_id', 'Базовый fake'];

/** The startup probes can time out before circular sees a reset or retransmission. */
export class DomainSearch {
  private readonly choices = new Map<string, number>();
  private readonly attempted = new Map<string, Set<number>>();
  constructor(private readonly memory: Pick<DomainMemory, 'current' | 'forget' | 'confirm' | 'seedArgs' | 'observe'>) {}

  begin(plan: ServicePlan): void {
    this.choices.clear();
    this.attempted.clear();
    for (const { hostname, decisive, scheme } of plan.targets) {
      if (!decisive || scheme === 'http') continue;
      if (plan.excludeDomains.some((domain) => hostname === domain || hostname.endsWith('.' + domain))) continue;
      if (!plan.tlsDomains.some((domain) => hostname === domain || hostname.endsWith('.' + domain))) continue;
      this.choices.set(hostname, this.memory.current(hostname) ?? 1);
    }
  }

  seedArgs() {
    return this.memory.seedArgs(this.choices);
  }

  observe(line: string) {
    const success = this.memory.observe(line);
    if (success && this.choices.has(success.host)) this.choices.set(success.host, success.n);
  }

  /** Keep successes fixed and advance only the failed hosts. Always verify the combination together. */
  update(report: ProbeReport): boolean {
    if (report.offline) return false;
    let retry = false;
    for (const result of report.results) {
      const host = result.target;
      const choice = this.choices.get(host);
      if (!choice || !isDecisiveProbe(result) || result.protocol === 'HTTP') continue;
      result.domainStrategy = DOMAIN_STRATEGIES[choice - 1];
      if (result.ok) {
        this.memory.confirm(host, choice);
        continue;
      }
      this.memory.forget(host);
      const tried = this.attempted.get(host) ?? new Set<number>();
      tried.add(choice);
      this.attempted.set(host, tried);
      if (tried.size === DOMAIN_STRATEGIES.length) continue;
      let next = choice;
      do {
        next = (next % DOMAIN_STRATEGIES.length) + 1;
      } while (tried.has(next));
      this.choices.set(host, next);
      retry = true;
    }
    return retry;
  }
}
