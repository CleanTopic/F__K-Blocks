/**
 * Safety net for desync arguments that reach winws2 from the search or from the saved preferences.
 * An argument list is accepted only if it equals, element by element, one of the candidates the generator
 * can produce, and each element matches a strict grammar: `--lua-desync=` or `--in-range=` followed by
 * characters from a small fixed alphabet. The preferences file is user-writable, so everything read from it
 * is checked again here before it can become a command line.
 */
import { allCandidateList, type AutoCandidate } from './candidates';

/** The only two flags a candidate may use, with the characters their values may contain. */
const ARGUMENT_GRAMMAR = /^--(?:lua-desync|in-range)=[A-Za-z0-9_=:,.+#-]{1,200}$/;

let known: Map<string, AutoCandidate> | null = null;
const candidates = (): Map<string, AutoCandidate> => {
  known ??= new Map(allCandidateList().map((candidate) => [candidate.args.join('\n'), candidate]));
  return known;
};

export function matchesArgumentGrammar(args: readonly unknown[]): args is string[] {
  return (
    args.length > 0 && args.length <= 8 && args.every((arg) => typeof arg === 'string' && ARGUMENT_GRAMMAR.test(arg))
  );
}

/** The generator's candidate with exactly these arguments, or null. */
export function findCandidate(args: unknown): AutoCandidate | null {
  if (!Array.isArray(args) || !matchesArgumentGrammar(args)) return null;
  return candidates().get(args.join('\n')) ?? null;
}

export const isAllowedDesyncArgs = (args: unknown): args is string[] => findCandidate(args) !== null;
