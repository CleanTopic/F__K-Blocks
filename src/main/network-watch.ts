import { networkInterfaces } from 'node:os';

/** Interfaces made by the app's own tunnels: their coming and going is the effect of a reconnect, not its cause. */
const OWN_TUNNELS = /^(sing-box|fkb-vpn|amneziawg)/i;

/** What the machine's real connectivity looks like: interface names with their usable addresses, sorted. */
export function networkFingerprint(read: typeof networkInterfaces = networkInterfaces): string {
  const rows: string[] = [];
  for (const [name, list] of Object.entries(read())) {
    if (OWN_TUNNELS.test(name)) continue;
    const addresses = (list ?? [])
      .filter(
        (item) =>
          !item.internal && !item.address.toLowerCase().startsWith('fe80') && !item.address.startsWith('169.254.'),
      )
      .map((item) => item.address)
      .sort();
    if (addresses.length) rows.push(`${name}=${addresses.join(',')}`);
  }
  return rows.sort().join(';');
}

export interface NetworkWatchOptions {
  fingerprint?: () => string;
  /** Called once the network has stopped changing for `settleMs` (an adapter often flaps while it comes up). */
  onChange(from: string, to: string): void;
  intervalMs?: number;
  settleMs?: number;
}

/** Polls the fingerprint; Electron has no network-change event in the main process. Returns a stop function. */
export function watchNetwork(options: NetworkWatchOptions): () => void {
  const read = options.fingerprint ?? networkFingerprint;
  const settle = options.settleMs ?? 3000;
  let known = read();
  let pending: string | null = null;
  let since = 0;
  const timer = setInterval(() => {
    const now = read();
    if (now === (pending ?? known)) {
      if (pending !== null && Date.now() - since >= settle) {
        const from = known;
        known = pending;
        pending = null;
        options.onChange(from, known);
      }
      return;
    }
    if (now === known) pending = null;
    else {
      pending = now;
      since = Date.now();
    }
  }, options.intervalMs ?? 2000);
  timer.unref();
  return () => clearInterval(timer);
}
