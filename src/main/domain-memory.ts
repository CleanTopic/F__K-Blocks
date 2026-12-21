import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '../engine/safe-write';
import { normalizeDomain } from '../shared/domains';

// shortcut: 128 remembered hosts, the unconfirmed ones evicted first; raise it or persist by use count if users report forgotten sites.
const MAX_HOSTS = 128;
// Leave space for the engine's other arguments under Windows' command line limit.
// shortcut: seeds beyond 8192 characters of command line are skipped; pass them in a file when more hosts must be remembered.
const MAX_SEED_LENGTH = 8192;

function dnsName(value: string): string | undefined {
  if (typeof value !== 'string' || value.length > 253 || !/^[a-zA-Z0-9.-]+$/.test(value)) return;
  const result = normalizeDomain(value);
  return result.ok && result.domain === value.toLowerCase() ? result.domain : undefined;
}

function validStrategy(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 6;
}

/** NEXT selects an unconfirmed candidate for the session. Only OK or explicit confirmation survives a restart. */
export class DomainMemory {
  private readonly file: string;
  private readonly hosts = new Map<string, { n: number; confirmed: boolean }>();
  private timer?: NodeJS.Timeout;
  private dirty = false;
  private queue = Promise.resolve();

  constructor(directory: string) {
    this.file = path.join(directory, 'domain-memory.json');
  }

  async load(): Promise<void> {
    try {
      const info = await lstat(this.file);
      if (!info.isFile() || info.size > 64 * 1024) return;
      const saved: unknown = JSON.parse(await readFile(this.file, 'utf8'));
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
      for (const [name, n] of Object.entries(saved)) {
        if (this.hosts.size >= MAX_HOSTS) break;
        const host = dnsName(name);
        if (host && validStrategy(n) && !this.hosts.has(host)) this.hosts.set(host, { n, confirmed: true });
      }
    } catch {
      // A missing or unreadable cache does not prevent startup.
    }
  }

  private successes(): [string, number][] {
    return [...this.hosts].filter(([, entry]) => entry.confirmed).map(([host, entry]) => [host, entry.n]);
  }

  seedArgs(overrides?: ReadonlyMap<string, number>): string[] {
    const seeds = new Map<string, number>();
    for (const [name, n] of overrides ?? []) {
      const host = dnsName(name);
      if (host && validStrategy(n)) seeds.set(host, n);
      if (seeds.size === MAX_HOSTS) break;
    }
    for (const [host, n] of this.successes().reverse()) {
      if (seeds.size === MAX_HOSTS) break;
      if (!seeds.has(host)) seeds.set(host, n);
    }
    // Spaces force Node to quote this Windows argument, preserving the Lua quotes through Cygwin.
    // Lua accepts semicolons between fields without triggering Cygwin's {a,b} expansion.
    const prefix = '--lua-init=fkb_seeds = {';
    const entries: string[] = [];
    let length = prefix.length + 2; // Surrounding quotes in the Windows command line.
    for (const [host, n] of seeds) {
      // Only a validated ASCII DNS name and a single decimal digit can reach this fixed Lua literal.
      const field = `['${host}']=${n}`;
      const cost = field.length + 1; // Separator or closing brace.
      if (length + cost > MAX_SEED_LENGTH) continue;
      entries.push(field);
      length += cost;
    }
    return entries.length ? [prefix + entries.join(';') + '}'] : [];
  }

  current(host: string): number | undefined {
    return this.hosts.get(dnsName(host) ?? '')?.n;
  }

  observe(line: string): { host: string; n: number } | undefined {
    if (line.length > 300) return;
    const match = /^FKB_(OK|NEXT)[ \t]+([a-zA-Z0-9.-]+)[ \t]+([1-6])$/.exec(line);
    if (!match) return;
    const host = dnsName(match[2]);
    if (!host) return;
    const n = Number(match[3]);
    this.record(host, n, match[1] === 'OK');
    if (match[1] === 'OK') return { host, n };
  }

  confirm(host: string, n: number): void {
    this.record(host, n, true);
  }

  forget(name: string): void {
    const host = dnsName(name);
    if (host && this.hosts.delete(host)) this.schedule();
  }

  private record(name: string, n: number, confirmed: boolean): void {
    const host = dnsName(name);
    if (!host || !validStrategy(n)) return;
    const previous = this.hosts.get(host);
    if (previous?.n === n && previous.confirmed === confirmed) return;
    this.hosts.delete(host);
    let changed = confirmed || previous?.confirmed;
    if (this.hosts.size >= MAX_HOSTS) {
      // Unconfirmed guesses go first; a confirmed strategy is dropped only when every entry is confirmed.
      const evicted = [...this.hosts].find(([, entry]) => !entry.confirmed) ?? [...this.hosts][0];
      this.hosts.delete(evicted[0]);
      changed ||= evicted[1].confirmed;
    }
    this.hosts.set(host, { n, confirmed });
    if (changed) this.schedule();
  }

  private schedule(): void {
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 500);
    this.timer.unref();
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    if (!this.dirty) return this.queue;
    this.dirty = false;
    const json = JSON.stringify(Object.fromEntries(this.successes()));
    this.queue = this.queue
      .then(() => writeFileAtomic(this.file, json))
      .catch(() => {
        // Best effort only. Retry the latest snapshot on the next flush.
        this.dirty = true;
      });
    return this.queue;
  }
}
