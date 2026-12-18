/** The caller must implement the transport and obtain explicit consent. */
export type ProbeKind = 'http1' | 'tls12' | 'tls13' | 'ping';
export type ProbeStatus = 'ok' | 'error' | 'timeout' | 'skipped';
export interface ProbeResult {
  target: string;
  kind: ProbeKind;
  status: ProbeStatus;
}
export type Probe = (target: string, kind: ProbeKind, signal: AbortSignal) => Promise<boolean>;

const kinds: ProbeKind[] = ['http1', 'tls12', 'tls13', 'ping'];

/** No transport is installed by this module. The caller supplies one only after consent. */
export async function inspectConnectivity(
  targets: readonly string[],
  consent: boolean,
  probe: Probe,
  timeoutMs = 5000,
): Promise<ProbeResult[]> {
  const boundedTimeout = Number.isFinite(timeoutMs) ? Math.min(30000, Math.max(1, timeoutMs)) : 5000;
  const results: ProbeResult[] = [];
  // Sequential requests limit load. Transports must respect the abort signal.
  for (const target of targets) {
    for (const kind of kinds) {
      if (!consent) {
        results.push({ target, kind, status: 'skipped' });
        continue;
      }
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const status = await Promise.race<ProbeStatus>([
          Promise.resolve().then(() => probe(target, kind, controller.signal)).then((ok) => ok ? 'ok' : 'error', () => 'error'),
          new Promise<ProbeStatus>((resolve) => {
            timer = setTimeout(() => { resolve('timeout'); controller.abort(); }, boundedTimeout);
          }),
        ]);
        results.push({ target, kind, status });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
  }
  return results;
}
