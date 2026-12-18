/**
 * Candidate generator of the automatic strategy search: a TypeScript port of the test order of
 * blockcheck2 (zapret2, MIT License, Copyright (c) 2016-2026 bol-van) for the TLS-over-TCP path.
 * Pure module: no Node or Electron imports, deterministic, no randomness and no user input.
 *
 * Every candidate is the list of arguments that replaces the TLS desync chain of the built-in profile
 * (the part after `--payload=tls_client_hello`). The order follows the order of the blockcheck2.d/standard
 * scripts; since the first working candidate ends the search, blockcheck2's "skip when a simpler method works"
 * logic (need_* flags) is implicit in that order.
 */
import { AUTO_STRATEGY_MAX_CANDIDATES } from '../../shared/config';
import {
  AUTOTTL_DELTAS,
  AUTOTTL_RANGE,
  BLOB_FAKE_TLS,
  BLOB_ZERO,
  FAKED_SPLIT,
  FAKE_MULTI_SPLIT,
  FAKE_REPEATS,
  FIXED_TTLS,
  HOSTFAKE_MIDHOST,
  OOB_URGENT_POINTERS,
  SEQOVL_DISORDER_PAIRS,
  SEQOVL_SPLITS,
  SPLIT_POSITIONS,
  TCPSEG_REPEATS,
  TCP_FOOLINGS,
} from './params';

export type CandidateFamily = 'tcpseg' | 'oob' | 'split' | 'seqovl' | 'fake' | 'faked' | 'fake-split' | 'hostfake';

export interface AutoCandidate {
  /** `auto-` + 8 hex digits of a hash of `args`: stable across runs and app versions. */
  id: string;
  family: CandidateFamily;
  /** Short Russian label shown in the UI. */
  name: string;
  /** Desync arguments of the TLS profile: only `--lua-desync=...` and `--in-range=...`, see allowlist.ts. */
  args: string[];
}

/** One way to make a fake packet die before the server: a fixed TTL, a fooling option or an automatic TTL. */
interface Slot {
  /** Parameter fragment for `--lua-desync`, e.g. `ip_ttl=4:ip6_ttl=4` or `badsum`. */
  param: string;
  label: string;
}

/** FNV-1a, 32 bit: enough for ~110 candidates, deterministic and dependency free. */
function hash8(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Id of a candidate with these arguments. */
export const candidateId = (args: readonly string[]): string => `auto-${hash8(args.join('\n'))}`;

const ttlSlots = (): Slot[] =>
  // blockcheck2 writes ip${IPVV}_ttl for the IP version under test; the Windows engine sees both, so both are set.
  FIXED_TTLS.map((ttl) => ({ param: `ip_ttl=${ttl}:ip6_ttl=${ttl}`, label: `TTL ${ttl}` }));
const foolingSlots = (): Slot[] => TCP_FOOLINGS.map((fooling) => ({ param: fooling, label: fooling }));
const autottlSlots = (): Slot[] =>
  AUTOTTL_DELTAS.map((delta) => ({
    param: `ip_autottl=-${delta},${AUTOTTL_RANGE}:ip6_autottl=-${delta},${AUTOTTL_RANGE}`,
    label: `автоTTL −${delta}`,
  }));

/** blockcheck2 order inside the "fake" families: fixed TTLs, then foolings, then automatic TTLs. */
const allSlots = (): Slot[] => [...ttlSlots(), ...foolingSlots(), ...autottlSlots()];
/** Compound families (fake + split, hostfakesplit) skip the fixed TTL steps: autottl covers them. */
const compoundSlots = (): Slot[] => [...foolingSlots(), ...autottlSlots()];

const desync = (spec: string): string => `--lua-desync=${spec}`;

function* tcpsegCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  // 15-misc.sh
  for (const repeats of TCPSEG_REPEATS) {
    for (const pos of ['0,1', '0,midsld']) {
      yield {
        family: 'tcpseg',
        name: `Начало пакета ×${repeats}, ${pos}`,
        args: [desync(`tcpseg:pos=${pos}:ip_id=rnd:repeats=${repeats}`)],
      };
    }
  }
}

function* oobCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  // 17-oob.sh
  for (const urp of OOB_URGENT_POINTERS) {
    yield {
      family: 'oob',
      name: `Срочные данные (OOB), urp ${urp}`,
      args: ['--in-range=-s1', desync(`oob:urp=${urp}`)],
    };
  }
}

function* splitCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  // 20-multi.sh: multisplit with every position, then multidisorder with every position.
  for (const func of ['multisplit', 'multidisorder']) {
    for (const pos of SPLIT_POSITIONS) {
      yield { family: 'split', name: `${func}, позиция ${pos}`, args: [desync(`${func}:pos=${pos}`)] };
    }
  }
}

function* seqovlCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  // 23-seqovl.sh (TLS 1.3 path, built-in fake_default_tls as the pattern; no custom pattern files, no Lua mods).
  yield {
    family: 'seqovl',
    name: 'tcpseg + seqovl',
    args: [desync('tcpseg:pos=0,-1:seqovl=1'), desync('drop')],
  };
  for (const pos of SEQOVL_SPLITS) {
    yield {
      family: 'seqovl',
      name: `multisplit + seqovl, позиция ${pos}`,
      args: [desync(`multisplit:pos=${pos}:seqovl=1`)],
    };
    yield {
      family: 'seqovl',
      name: `multisplit + seqovl с образцом TLS, позиция ${pos}`,
      args: [desync(`multisplit:pos=${pos}:seqovl=#${BLOB_FAKE_TLS}:seqovl_pattern=${BLOB_FAKE_TLS}`)],
    };
  }
  for (const [first, second] of SEQOVL_DISORDER_PAIRS) {
    yield {
      family: 'seqovl',
      name: `multidisorder + seqovl, позиция ${second}`,
      args: [desync(`multidisorder:pos=${second}:seqovl=${first}`)],
    };
  }
}

/** 25-fake.sh (TLS path): the three fake payload forms kept from blockcheck2's five, in their order. */
function* fakeCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  const repeats = `repeats=${FAKE_REPEATS}`;
  for (const slot of allSlots()) {
    yield {
      family: 'fake',
      name: `fake, ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:${repeats}`)],
    };
    yield {
      family: 'fake',
      name: `fake нулевой, ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_ZERO}:${slot.param}:${repeats}`)],
    };
    yield {
      family: 'fake',
      name: `fake с подменой TLS, ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:tls_mod=rnd,dupsid,padencap:${repeats}`)],
    };
  }
}

/** 30-faked.sh: fakedsplit / fakeddisorder with the same slots. */
function* fakedCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  for (const func of ['fakedsplit', 'fakeddisorder']) {
    for (const slot of allSlots()) {
      yield {
        family: 'faked',
        name: `${func}, ${slot.label}`,
        args: [desync(`${func}:pos=${FAKED_SPLIT}:${slot.param}:repeats=${FAKE_REPEATS}`)],
      };
    }
  }
}

/** 50-fake-multi.sh: fake followed by multisplit / multidisorder. */
function* fakeSplitCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  for (const func of ['multisplit', 'multidisorder']) {
    for (const slot of compoundSlots()) {
      yield {
        family: 'fake-split',
        name: `fake + ${func}, ${slot.label}`,
        args: [
          desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:repeats=${FAKE_REPEATS}`),
          desync(`${func}:pos=${FAKE_MULTI_SPLIT}`),
        ],
      };
    }
  }
}

/** 35-hostfake.sh: hostfakesplit, plain and with a split inside the host name. */
function* hostfakeCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  for (const slot of compoundSlots()) {
    yield {
      family: 'hostfake',
      name: `hostfakesplit, ${slot.label}`,
      args: [desync(`hostfakesplit:${slot.param}:repeats=${FAKE_REPEATS}`)],
    };
    yield {
      family: 'hostfake',
      name: `hostfakesplit + midhost, ${slot.label}`,
      args: [desync(`hostfakesplit:midhost=${HOSTFAKE_MIDHOST}:${slot.param}:repeats=${FAKE_REPEATS}`)],
    };
  }
}

/**
 * Order of the families: the order of the blockcheck2.d/standard scripts (15-misc, 17-oob, 20-multi, 23-seqovl,
 * 25-fake, 30-faked, 35-hostfake, 50-fake-multi). 24-syndata, 55-fake-faked and 60-fake-hostfake are not ported;
 * see docs/auto-strategy.md.
 */
function* allCandidates(): Generator<Omit<AutoCandidate, 'id'>> {
  yield* tcpsegCandidates();
  yield* oobCandidates();
  yield* splitCandidates();
  yield* seqovlCandidates();
  yield* fakeCandidates();
  yield* fakedCandidates();
  yield* hostfakeCandidates();
  yield* fakeSplitCandidates();
}

export interface GenerateOptions {
  /** Maximum number of candidates; defaults to AUTO_STRATEGY_MAX_CANDIDATES. */
  limit?: number;
  /** Candidate ids that must not appear in the result (for instance, a strategy that was already tried). */
  exclude?: ReadonlySet<string>;
}

/** Candidates in blockcheck2 order. Deterministic: the same call always returns the same list. */
export function generateCandidates(options: GenerateOptions = {}): AutoCandidate[] {
  const limit = Math.max(0, Math.floor(options.limit ?? AUTO_STRATEGY_MAX_CANDIDATES));
  const result: AutoCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of allCandidates()) {
    if (result.length >= limit) break;
    const id = candidateId(candidate.args);
    if (seen.has(id) || options.exclude?.has(id)) continue;
    seen.add(id);
    result.push({ id, ...candidate });
  }
  return result;
}

/** The whole list without a limit; the allowlist is built from it. */
export function allCandidateList(): AutoCandidate[] {
  return generateCandidates({ limit: Number.MAX_SAFE_INTEGER });
}
