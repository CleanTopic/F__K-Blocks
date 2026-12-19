import { CONTROL_SERVICE_ID, PROBE_SCREEN_MIN_TIMEOUT_MS, PROBE_TIMEOUT_MS } from '../shared/config';
import type { ProbeResult } from '../shared/contracts';

/**
 * Timeout of the quick screen of a search candidate, from how fast this network answers: five times the median time
 * of the control requests that passed (they never go through the bypass) plus half a second, between the minimum
 * and the regular probe timeout. A slow connection keeps the full timeout; a fast one rejects a candidate that
 * leaves the connection hanging after about two seconds instead of three. The candidate that passes the screen is
 * confirmed with the regular timeout.
 */
export function screenTimeoutMs(results: readonly ProbeResult[]): number {
  const times = results
    .filter((result) => result.serviceId === CONTROL_SERVICE_ID && result.ok && result.latencyMs != null)
    .map((result) => result.latencyMs as number)
    .sort((a, b) => a - b);
  if (!times.length) return PROBE_TIMEOUT_MS;
  const median = times[Math.floor((times.length - 1) / 2)];
  return Math.min(PROBE_TIMEOUT_MS, Math.max(PROBE_SCREEN_MIN_TIMEOUT_MS, Math.round(median * 5 + 500)));
}
