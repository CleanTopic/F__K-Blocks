/**
 * Safety net for desync arguments that reach winws2 from the search or from the saved preferences.
 * An argument list is accepted only if it equals, element by element, one of the candidates the generator
 * can produce for that protocol, and each element matches a strict grammar: `--lua-desync=` or `--in-range=`
 * followed by characters from a small fixed alphabet. The preferences file is user-writable, so everything read
 * from it is checked again here before it can become a command line.
 */
import { allCandidateList, CANDIDATE_PROTOCOLS, type AutoCandidate, type CandidateProtocol } from './candidates';

/** The only two flags a candidate may use, with the characters their values may contain. */
const ARGUMENT_GRAMMAR = /^--(?:lua-desync|in-range)=[A-Za-z0-9_=:,.+#-]{1,200}$/;

const known = new Map<CandidateProtocol, Map<string, AutoCandidate>>();
const candidates = (protocol: CandidateProtocol): Map<string, AutoCandidate> => {
  let map = known.get(protocol);
  if (!map) {
    map = new Map(allCandidateList(protocol).map((candidate) => [candidate.args.join('\n'), candidate]));
    known.set(protocol, map);
  }
  return map;
};

export function matchesArgumentGrammar(args: readonly unknown[]): args is string[] {
  return (
    args.length > 0 && args.length <= 8 && args.every((arg) => typeof arg === 'string' && ARGUMENT_GRAMMAR.test(arg))
  );
}

/** The generator's candidate of `protocol` (TLS by default) with exactly these arguments, or null. */
export function findCandidate(args: unknown, protocol: CandidateProtocol = 'tls'): AutoCandidate | null {
  if (!CANDIDATE_PROTOCOLS.includes(protocol)) return null;
  if (!Array.isArray(args) || !matchesArgumentGrammar(args)) return null;
  return candidates(protocol).get(args.join('\n')) ?? null;
}

export const isAllowedDesyncArgs = (args: unknown, protocol: CandidateProtocol = 'tls'): args is string[] =>
  findCandidate(args, protocol) !== null;

/** Same as `findCandidate`, named for the callers that validate one chain of a stored strategy. */
export const allowedChain = findCandidate;
