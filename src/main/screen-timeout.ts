import { CONTROL_SERVICE_ID, PROBE_SCREEN_MIN_TIMEOUT_MS, PROBE_TIMEOUT_MS } from '../shared/config';
import type { ProbeResult } from '../shared/contracts';

/**
 * Timeout of the quick screen of a search candidate, from how fast this network answers: three times the slower control response plus half a second, bounded by the normal request timeout.
 * One successful measurement gets an extra safety margin. Full verification always uses the regular timeout.
 */
export function screenTimeoutMs(results: readonly ProbeResult[]): number {
  const times = results
    .filter((result) => result.serviceId === CONTROL_SERVICE_ID && result.ok && result.latencyMs != null)
    .map((result) => result.latencyMs as number)
    .sort((a, b) => a - b);
  if (!times.length) return PROBE_TIMEOUT_MS;
  const latency = times[Math.floor(times.length / 2)];
  const estimate = times.length === 1 ? Math.max(1800, latency * 5 + 500) : latency * 3 + 500;
  return Math.min(PROBE_TIMEOUT_MS, Math.max(PROBE_SCREEN_MIN_TIMEOUT_MS, Math.round(estimate)));
}
