/**
 * An automatically found strategy is up to three desync chains: TLS (always), HTTP and QUIC (optional, when the
 * search had to change them). This module turns the chains into one id and name and validates a stored set of
 * chains: every chain must be exactly a candidate of its own protocol.
 */
import { allowedChain } from './allowlist';
import { hashId, type AutoCandidate } from './candidates';

export interface ChainCandidates {
  tls: AutoCandidate;
  http: AutoCandidate | null;
  quic: AutoCandidate | null;
}

export interface ResolvedStrategy extends ChainCandidates {
  /** `auto-` + 8 hex digits; equal to the TLS candidate id when there is no HTTP or QUIC chain. */
  id: string;
  /** Russian label: the TLS candidate and the other changed chains. */
  name: string;
}

export function composeStrategy(chains: ChainCandidates): ResolvedStrategy {
  const { tls, http, quic } = chains;
  return {
    ...chains,
    id: http || quic ? `auto-${hashId(`${tls.id}|${http?.id ?? ''}|${quic?.id ?? ''}`)}` : tls.id,
    name: [tls.name, http?.name, quic?.name].filter(Boolean).join(' + '),
  };
}

/**
 * Validates stored chains. `tls` must be a TLS candidate; `http` and `quic` are absent (undefined or null) or
 * candidates of their own protocol. Anything else, including an unknown value of an optional chain, gives null.
 */
export function resolveStoredStrategy(stored: {
  args?: unknown;
  httpArgs?: unknown;
  quicArgs?: unknown;
}): ResolvedStrategy | null {
  const tls = allowedChain(stored.args, 'tls');
  if (!tls) return null;
  let http: AutoCandidate | null = null;
  let quic: AutoCandidate | null = null;
  if (stored.httpArgs !== undefined && stored.httpArgs !== null) {
    http = allowedChain(stored.httpArgs, 'http');
    if (!http) return null;
  }
  if (stored.quicArgs !== undefined && stored.quicArgs !== null) {
    quic = allowedChain(stored.quicArgs, 'quic');
    if (!quic) return null;
  }
  return composeStrategy({ tls, http, quic });
}
