import type { ProbeResult } from './contracts';

export type ServiceVerdict = 'waiting' | 'available' | 'unavailable';

/** Web probes use negotiated HTTP on macOS and explicit HTTP/1.1 on Windows. */
export function isDecisiveProbe(result: ProbeResult): boolean {
  return result.decisive && ['HTTP/1.1', 'HTTPS', 'HTTP'].includes(result.protocol);
}
const decisiveResults = (results: readonly ProbeResult[], serviceId: string): ProbeResult[] =>
  results.filter((result) => result.serviceId === serviceId && isDecisiveProbe(result));

/** Shared by the main process (strategy success) and the renderer (status rows). */
export function serviceVerdict(results: readonly ProbeResult[], serviceId: string): ServiceVerdict {
  const decisive = decisiveResults(results, serviceId);
  if (decisive.length === 0) return 'waiting';
  return decisive.every((result) => result.ok) ? 'available' : 'unavailable';
}

/**
 * A strategy works when every enabled service is available.
 * With no enabled services there is nothing to confirm, so the answer is always false.
 */
export function allServicesAvailable(results: readonly ProbeResult[], serviceIds: readonly string[]): boolean {
  return serviceIds.length > 0 && serviceIds.every((id) => serviceVerdict(results, id) === 'available');
}
