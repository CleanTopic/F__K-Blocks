/**
 * Candidate generator of the automatic strategy search: a TypeScript port of the test order of
 * blockcheck2 (zapret2, MIT License, Copyright (c) 2016-2026 bol-van) for three protocols: TLS over TCP,
 * plain HTTP (TCP port 80) and QUIC (UDP 443). Pure module: no Node or Electron imports, deterministic,
 * no randomness and no user input.
 *
 * Every candidate is the list of `--lua-desync=...` arguments that replaces the desync chain of one profile
 * of the built-in engine configuration (the part after `--payload=tls_client_hello`, `--payload=http_req` or
 * `--payload=quic_initial`). Inside a family the order and the values follow blockcheck2.d/standard; the order
 * of the families is a priority (the families that work most often go first), see docs/auto-strategy.md.
 * The first working candidate ends the search, so blockcheck2's "skip when a simpler method works" logic
 * (need_* flags) is implicit in that order.
 *
 * Two modes share one ordering: `fast` is the subset flagged `fast` (about forty candidates per protocol), `full`
 * is the same prefix followed by the rest of the core (the value subsets of params.ts) and then by the extended
 * candidates, which come from the complete blockcheck2 value lists.
 */
import { BLOB_GOOGLE_QUIC, BLOB_GOOGLE_TLS } from '../blob-names';
import { AUTO_STRATEGY_MAX_CANDIDATES } from '../../shared/config';
import {
  ALL_AUTOTTL_DELTAS,
  ALL_FAKED_SPLITS,
  ALL_FOOLINGS,
  ALL_SEQOVL_DISORDER_PAIRS,
  ALL_SEQOVL_SPLITS,
  ALL_TCPSEG_REPEATS,
  ALL_TLS_SPLITS,
  ALL_TTLS,
  AUTOTTL_DELTAS,
  AUTOTTL_RANGE,
  BLOB_FAKE_HTTP,
  BLOB_FAKE_QUIC,
  BLOB_FAKE_TLS,
  BLOB_ZERO,
  FAKED_SPLIT,
  FAKE_MULTI_SPLIT,
  FAKE_REPEATS,
  FAST_AUTOTTL_DELTAS,
  FAST_FOOLINGS,
  FAST_HTTP_SPLIT_POSITIONS,
  FAST_SPLIT_POSITIONS,
  FAST_TTLS,
  FIXED_TTLS,
  HOSTFAKE_DISORDER,
  HOSTFAKE_MIDHOST,
  HOSTFAKE_VARIANTS,
  HTTP_BASIC,
  HTTP_FAKED_SPLIT,
  HTTP_SEQOVL_DISORDER_PAIRS,
  HTTP_SEQOVL_SPLITS,
  HTTP_SPLIT_POSITIONS,
  HTTP_TCPSEG_POSITIONS,
  OOB_URGENT_POINTERS,
  QUIC_FAKE_REPEATS,
  QUIC_IPFRAG_POSITIONS,
  SEQOVL_DISORDER_PAIRS,
  SEQOVL_SPLITS,
  SPLIT_POSITIONS,
  TCPSEG_REPEATS,
  TCP_FOOLINGS,
} from './params';

/** The three profiles of the engine configuration that a search can change. */
export type CandidateProtocol = 'tls' | 'http' | 'quic';
export const CANDIDATE_PROTOCOLS: readonly CandidateProtocol[] = ['tls', 'http', 'quic'];

/**
 * `fast`: about forty candidates per protocol, tried first; `full`: everything blockcheck2 tests that can work with a
 * hostlist: the fast ones, then the rest of the core, then the extended candidates (the complete value lists).
 */
export type SearchMode = 'fast' | 'full';
export const SEARCH_MODES: readonly SearchMode[] = ['fast', 'full'];

export type CandidateFamily =
  | 'tcpseg'
  | 'oob'
  | 'split'
  | 'seqovl'
  | 'fake'
  | 'faked'
  | 'fake-split'
  | 'fake-faked'
  | 'hostfake'
  | 'fake-hostfake'
  | 'http-basic'
  | 'quic-fake'
  | 'quic-ipfrag';

export interface AutoCandidate {
  /**
   * `auto-` + 8 hex digits of a hash of the protocol and `args`: stable across runs and app versions.
   * TLS ids are the hash of the arguments alone, exactly as in the first version of the search, so that
   * strategies saved by it stay valid.
   */
  id: string;
  protocol: CandidateProtocol;
  family: CandidateFamily;
  /** Short Russian label shown in the UI. */
  name: string;
  /** Desync arguments of the profile: only `--lua-desync=...` and `--in-range=...`, see allowlist.ts. */
  args: string[];
  /** Part of the quick mode. */
  fast: boolean;
  /** Only in the full mode and after the whole core: a value or combination outside the core subsets. */
  extended: boolean;
}

type Draft = Omit<AutoCandidate, 'id' | 'protocol' | 'extended'>;

/** One way to make a fake packet die before the server: a fixed TTL, a fooling option or an automatic TTL. */
interface Slot {
  /** Parameter fragment for `--lua-desync`, e.g. `ip_ttl=4:ip6_ttl=4` or `badsum`. */
  param: string;
  label: string;
  /** Used by the quick mode. */
  fast: boolean;
}

/** FNV-1a, 32 bit (8 hex digits): enough for a few hundred candidates, deterministic and dependency free. */
export function hashId(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Id of a candidate with these arguments. The TLS id is the plain hash of the arguments (compatible with the
 * first version of the search); the other protocols mix their name in, because the same arguments such as
 * `multisplit:pos=midsld` are different candidates for another profile.
 */
export const candidateId = (args: readonly string[], protocol: CandidateProtocol = 'tls'): string =>
  `auto-${hashId(protocol === 'tls' ? args.join('\n') : `${protocol}\n${args.join('\n')}`)}`;

const ttlSlots = (): Slot[] =>
  // blockcheck2 writes ip${IPVV}_ttl for the IP version under test; the Windows engine sees both, so both are set.
  FIXED_TTLS.map((ttl) => ({
    param: `ip_ttl=${ttl}:ip6_ttl=${ttl}`,
    label: `TTL ${ttl}`,
    fast: (FAST_TTLS as readonly number[]).includes(ttl),
  }));
const foolingSlots = (): Slot[] =>
  TCP_FOOLINGS.map((fooling) => ({
    param: fooling,
    label: fooling,
    fast: (FAST_FOOLINGS as readonly string[]).includes(fooling),
  }));
const autottlSlots = (): Slot[] =>
  AUTOTTL_DELTAS.map((delta) => ({
    param: `ip_autottl=-${delta},${AUTOTTL_RANGE}:ip6_autottl=-${delta},${AUTOTTL_RANGE}`,
    label: `автоTTL −${delta}`,
    fast: (FAST_AUTOTTL_DELTAS as readonly number[]).includes(delta),
  }));

/** blockcheck2 order inside the "fake" families: fixed TTLs, then foolings, then automatic TTLs. */
const allSlots = (): Slot[] => [...ttlSlots(), ...foolingSlots(), ...autottlSlots()];
/** Compound families (fake + split, hostfakesplit) skip the fixed TTL steps: autottl covers them. */
const compoundSlots = (): Slot[] => [...foolingSlots(), ...autottlSlots()];

const desync = (spec: string): string => `--lua-desync=${spec}`;
const repeats = `repeats=${FAKE_REPEATS}`;
const isFastPosition = (positions: readonly string[], pos: string): boolean => positions.includes(pos);

// ---------------------------------------------------------------------------------------------- TLS

function* tcpsegTls(): Generator<Draft> {
  // 15-misc.sh
  for (const count of TCPSEG_REPEATS) {
    for (const pos of ['0,1', '0,midsld']) {
      yield {
        family: 'tcpseg',
        name: `Начало пакета ×${count}, ${pos}`,
        args: [desync(`tcpseg:pos=${pos}:ip_id=rnd:repeats=${count}`)],
        fast: count === 1,
      };
    }
  }
}

function* oobTls(): Generator<Draft> {
  // 17-oob.sh. The manual of zapret2 says that oob cannot be filtered by hostlist (it works on the handshake, before
  // the host name is known), so these candidates are the least likely to work and are never part of the quick mode.
  for (const urp of OOB_URGENT_POINTERS) {
    yield {
      family: 'oob',
      name: `Срочные данные (OOB), urp ${urp}`,
      args: ['--in-range=-s1', desync(`oob:urp=${urp}`)],
      fast: false,
    };
  }
}

function* splitTls(): Generator<Draft> {
  // 20-multi.sh: multisplit with every position, then multidisorder with every position.
  for (const func of ['multisplit', 'multidisorder']) {
    for (const pos of SPLIT_POSITIONS) {
      yield {
        family: 'split',
        name: `${func}, позиция ${pos}`,
        args: [desync(`${func}:pos=${pos}`)],
        fast: isFastPosition(FAST_SPLIT_POSITIONS, pos),
      };
    }
  }
}

function* seqovlTls(): Generator<Draft> {
  // 23-seqovl.sh (TLS 1.3 path, built-in fake_default_tls as the pattern; no custom pattern files, no Lua mods).
  yield {
    family: 'seqovl',
    name: 'tcpseg + seqovl',
    args: [desync('tcpseg:pos=0,-1:seqovl=1'), desync('drop')],
    fast: true,
  };
  for (const pos of SEQOVL_SPLITS) {
    yield {
      family: 'seqovl',
      name: `multisplit + seqovl, позиция ${pos}`,
      args: [desync(`multisplit:pos=${pos}:seqovl=1`)],
      fast: pos === '10',
    };
    yield {
      family: 'seqovl',
      name: `multisplit + seqovl с образцом TLS, позиция ${pos}`,
      args: [desync(`multisplit:pos=${pos}:seqovl=#${BLOB_FAKE_TLS}:seqovl_pattern=${BLOB_FAKE_TLS}`)],
      fast: false,
    };
  }
  for (const [first, second] of SEQOVL_DISORDER_PAIRS) {
    yield {
      family: 'seqovl',
      name: `multidisorder + seqovl, позиция ${second}`,
      args: [desync(`multidisorder:pos=${second}:seqovl=${first}`)],
      fast: false,
    };
  }
}

/** 25-fake.sh (TLS path): the three fake payload forms kept from blockcheck2's five, in their order. */
function* fakeTls(): Generator<Draft> {
  for (const slot of allSlots()) {
    yield {
      family: 'fake',
      name: `fake, ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:${repeats}`)],
      fast: slot.fast,
    };
    yield {
      family: 'fake',
      name: `fake нулевой, ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_ZERO}:${slot.param}:${repeats}`)],
      fast: false,
    };
    yield {
      family: 'fake',
      name: `fake с подменой TLS, ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:tls_mod=rnd,dupsid,padencap:${repeats}`)],
      fast: false,
    };
  }
}

/** 30-faked.sh: fakedsplit / fakeddisorder with the same slots. */
function* fakedTls(): Generator<Draft> {
  for (const func of ['fakedsplit', 'fakeddisorder']) {
    for (const slot of allSlots()) {
      yield {
        family: 'faked',
        name: `${func}, ${slot.label}`,
        args: [desync(`${func}:pos=${FAKED_SPLIT}:${slot.param}:repeats=${FAKE_REPEATS}`)],
        fast: slot.fast,
      };
    }
  }
}

/** 35-hostfake.sh: hostfakesplit, plain and with a split inside the host name; then the less usual variants. */
function* hostfakeTls(): Generator<Draft> {
  for (const slot of compoundSlots()) {
    yield {
      family: 'hostfake',
      name: `hostfakesplit, ${slot.label}`,
      args: [desync(`hostfakesplit:${slot.param}:${repeats}`)],
      fast: slot.fast,
    };
    yield {
      family: 'hostfake',
      name: `hostfakesplit + midhost, ${slot.label}`,
      args: [desync(`hostfakesplit:midhost=${HOSTFAKE_MIDHOST}:${slot.param}:${repeats}`)],
      fast: slot.fast,
    };
  }
  // The same file also tries `nofake1`, `nofake2` and `disorder_after` (the other combinations are left out).
  for (const variant of ['nofake1', 'nofake2', HOSTFAKE_DISORDER]) {
    for (const slot of compoundSlots()) {
      yield {
        family: 'hostfake',
        name: `hostfakesplit ${variant}, ${slot.label}`,
        args: [desync(`hostfakesplit:${variant}:${slot.param}:${repeats}`)],
        fast: false,
      };
    }
  }
}

/** 50-fake-multi.sh: fake followed by multisplit / multidisorder. */
function* fakeSplitTls(): Generator<Draft> {
  for (const func of ['multisplit', 'multidisorder']) {
    for (const slot of compoundSlots()) {
      yield {
        family: 'fake-split',
        name: `fake + ${func}, ${slot.label}`,
        args: [
          desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:${repeats}`),
          desync(`${func}:pos=${FAKE_MULTI_SPLIT}`),
        ],
        fast: slot.fast,
      };
    }
  }
}

/** 55-fake-faked.sh: fake followed by fakedsplit / fakeddisorder, the same fooling in both. */
function* fakeFakedTls(): Generator<Draft> {
  for (const func of ['fakedsplit', 'fakeddisorder']) {
    for (const slot of compoundSlots()) {
      yield {
        family: 'fake-faked',
        name: `fake + ${func}, ${slot.label}`,
        args: [
          desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:${repeats}`),
          desync(`${func}:pos=${FAKED_SPLIT}:${slot.param}`),
        ],
        fast: false,
      };
    }
  }
}

/** 60-fake-hostfake.sh: fake followed by hostfakesplit, plain and with `midhost`. */
function* fakeHostfakeTls(): Generator<Draft> {
  for (const slot of compoundSlots()) {
    yield {
      family: 'fake-hostfake',
      name: `fake + hostfakesplit, ${slot.label}`,
      args: [
        desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:${repeats}`),
        desync(`hostfakesplit:${slot.param}:${repeats}`),
      ],
      fast: false,
    };
    yield {
      family: 'fake-hostfake',
      name: `fake + hostfakesplit + midhost, ${slot.label}`,
      args: [
        desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:${repeats}`),
        desync(`hostfakesplit:midhost=${HOSTFAKE_MIDHOST}:${slot.param}:${repeats}`),
      ],
      fast: false,
    };
  }
}

/**
 * Priority order of the TLS families. Each family keeps its blockcheck2 order inside. The cheap single-step
 * splits and the fake-based families come first, the long compound ones and the rarely useful ones (tcpseg,
 * seqovl, oob) last. A heuristic, not a measurement.
 */
function* allTls(): Generator<Draft> {
  yield* splitTls();
  yield* fakeTls();
  yield* fakedTls();
  yield* hostfakeTls();
  yield* fakeSplitTls();
  yield* seqovlTls();
  yield* tcpsegTls();
  yield* fakeFakedTls();
  yield* fakeHostfakeTls();
  yield* oobTls();
}

// ---------------------------------------------------------------------------------------------- HTTP

function* basicHttp(): Generator<Draft> {
  // 10-http-basic.sh
  for (const func of HTTP_BASIC) {
    yield { family: 'http-basic', name: `HTTP: ${func.replace(':spell=', ' ')}`, args: [desync(func)], fast: true };
  }
}

function* tcpsegHttp(): Generator<Draft> {
  // 15-misc.sh
  for (const count of TCPSEG_REPEATS) {
    for (const pos of HTTP_TCPSEG_POSITIONS) {
      yield {
        family: 'tcpseg',
        name: `HTTP: начало пакета ×${count}, ${pos}`,
        args: [desync(`tcpseg:pos=${pos}:ip_id=rnd:repeats=${count}`)],
        fast: false,
      };
    }
  }
}

function* splitHttp(): Generator<Draft> {
  // 20-multi.sh
  for (const func of ['multisplit', 'multidisorder']) {
    for (const pos of HTTP_SPLIT_POSITIONS) {
      yield {
        family: 'split',
        name: `HTTP: ${func}, ${pos}`,
        args: [desync(`${func}:pos=${pos}`)],
        fast: isFastPosition(FAST_HTTP_SPLIT_POSITIONS, pos),
      };
    }
  }
}

/** 25-fake.sh (HTTP path): the fake HTTP request and the zero blob. */
function* fakeHttp(): Generator<Draft> {
  for (const slot of allSlots()) {
    yield {
      family: 'fake',
      name: `HTTP: fake, ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_FAKE_HTTP}:${slot.param}:${repeats}`)],
      fast: slot.fast,
    };
    yield {
      family: 'fake',
      name: `HTTP: fake нулевой, ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_ZERO}:${slot.param}:${repeats}`)],
      fast: false,
    };
  }
}

/** 30-faked.sh (HTTP path). */
function* fakedHttp(): Generator<Draft> {
  for (const func of ['fakedsplit', 'fakeddisorder']) {
    for (const slot of allSlots()) {
      yield {
        family: 'faked',
        name: `HTTP: ${func}, ${slot.label}`,
        args: [desync(`${func}:pos=${HTTP_FAKED_SPLIT}:${slot.param}:${repeats}`)],
        fast: slot.fast && !slot.param.startsWith('ip_ttl='),
      };
    }
  }
}

/** 35-hostfake.sh (HTTP path). */
function* hostfakeHttp(): Generator<Draft> {
  for (const slot of compoundSlots()) {
    yield {
      family: 'hostfake',
      name: `HTTP: hostfakesplit, ${slot.label}`,
      args: [desync(`hostfakesplit:${slot.param}:${repeats}`)],
      fast: false,
    };
    yield {
      family: 'hostfake',
      name: `HTTP: hostfakesplit + midhost, ${slot.label}`,
      args: [desync(`hostfakesplit:midhost=${HOSTFAKE_MIDHOST}:${slot.param}:${repeats}`)],
      fast: false,
    };
  }
}

/** 50-fake-multi.sh (HTTP path). */
function* fakeSplitHttp(): Generator<Draft> {
  for (const func of ['multisplit', 'multidisorder']) {
    for (const slot of compoundSlots()) {
      yield {
        family: 'fake-split',
        name: `HTTP: fake + ${func}, ${slot.label}`,
        args: [
          desync(`fake:blob=${BLOB_FAKE_HTTP}:${slot.param}:${repeats}`),
          desync(`${func}:pos=${HTTP_FAKED_SPLIT}`),
        ],
        fast: false,
      };
    }
  }
}

function* allHttp(): Generator<Draft> {
  yield* basicHttp();
  yield* splitHttp();
  yield* fakeHttp();
  yield* fakedHttp();
  yield* hostfakeHttp();
  yield* fakeSplitHttp();
  yield* tcpsegHttp();
}

// ---------------------------------------------------------------------------------------------- QUIC

/** 90-quic.sh: `fake` with 1, 2, 5, 10, 20 repeats; then IP fragmentation, alone and after a fake. */
function* allQuic(): Generator<Draft> {
  for (const count of QUIC_FAKE_REPEATS) {
    yield {
      family: 'quic-fake',
      name: `QUIC: fake ×${count}`,
      args: [desync(`fake:blob=${BLOB_FAKE_QUIC}:repeats=${count}`)],
      fast: true,
    };
  }
  for (const pos of QUIC_IPFRAG_POSITIONS) {
    yield {
      family: 'quic-ipfrag',
      name: `QUIC: фрагментация IP, ${pos}`,
      args: [desync(`send:ipfrag:ipfrag_pos_udp=${pos}`), desync('drop')],
      fast: pos === 8 || pos === 32,
    };
  }
  for (const pos of QUIC_IPFRAG_POSITIONS) {
    yield {
      family: 'quic-ipfrag',
      name: `QUIC: fake + фрагментация IP, ${pos}`,
      args: [
        desync(`fake:blob=${BLOB_FAKE_QUIC}:${repeats}`),
        desync(`send:ipfrag:ipfrag_pos_udp=${pos}`),
        desync('drop'),
      ],
      fast: false,
    };
  }
}

// ------------------------------------------------------------------------------------------- extended

/** Every TTL, fooling and automatic TTL delta of blockcheck2, in its order. Nothing is fast: those are in the core. */
const fullSlots = (): Slot[] => [
  ...ALL_TTLS.map((ttl) => ({ param: `ip_ttl=${ttl}:ip6_ttl=${ttl}`, label: `TTL ${ttl}`, fast: false })),
  ...ALL_FOOLINGS.map((fooling) => ({ param: fooling, label: fooling, fast: false })),
  ...ALL_AUTOTTL_DELTAS.map((delta) => ({
    param: `ip_autottl=-${delta},${AUTOTTL_RANGE}:ip6_autottl=-${delta},${AUTOTTL_RANGE}`,
    label: `автоTTL −${delta}`,
    fast: false,
  })),
];

/** A position in a name: the long list of positions would not fit. */
const posLabel = (pos: string): string => (pos.length > 16 ? 'список позиций' : pos);

interface Form {
  label: string;
  args: string[];
}

/** 25-fake.sh, 50, 55: the five forms of the fake ClientHello (the same fooling in all of them). */
const tlsFakeForms = (param: string): Form[] => [
  { label: 'вид 1', args: [desync(`fake:blob=${BLOB_FAKE_TLS}:${param}:${repeats}`)] },
  { label: 'вид 2, нулевой', args: [desync(`fake:blob=${BLOB_ZERO}:${param}:${repeats}`)] },
  {
    label: 'вид 3, нулевой и подмена',
    args: [
      desync(`fake:blob=${BLOB_ZERO}:${param}:${repeats}`),
      desync(`fake:blob=${BLOB_FAKE_TLS}:${param}:tls_mod=rnd,dupsid:${repeats}`),
    ],
  },
  { label: 'вид 4, multisplit', args: [desync(`multisplit:blob=${BLOB_FAKE_TLS}:${param}:pos=2:nodrop:${repeats}`)] },
  {
    label: 'вид 5, padencap',
    args: [desync(`fake:blob=${BLOB_FAKE_TLS}:${param}:tls_mod=rnd,dupsid,padencap:${repeats}`)],
  },
];

/** The fake HTTP request and the zero blob (25-fake.sh, HTTP path). */
const httpFakeForms = (param: string): Form[] => [
  { label: 'HTTP-фейк', args: [desync(`fake:blob=${BLOB_FAKE_HTTP}:${param}:${repeats}`)] },
  { label: 'нулевой', args: [desync(`fake:blob=${BLOB_ZERO}:${param}:${repeats}`)] },
];

/** 35-hostfake.sh: `hostfakesplit` with and without `disorder_after`, with the optional `nofake` and `midhost` parts. */
const hostfakeSpecs = (param: string): Array<{ label: string; spec: string }> =>
  ['', `${HOSTFAKE_DISORDER}:`].flatMap((disorder) =>
    HOSTFAKE_VARIANTS.map((variant) => ({
      label: `${disorder ? 'disorder_after ' : ''}${variant.replace(/:$/, '').replace(`midhost=${HOSTFAKE_MIDHOST}`, 'midhost').replace(':', '+') || 'простой'}`,
      spec: `hostfakesplit:${disorder}${variant}${param}:${repeats}`,
    })),
  );

function* extendedTls(): Generator<Draft> {
  const slots = fullSlots();
  const none = { fast: false } as const;
  // The real Google ClientHello of the zapret2 release (the 681-byte payload Flowseal's general.bat uses) as a pattern and as a fake.
  yield* seqovlExtended(ALL_SEQOVL_SPLITS, ALL_SEQOVL_DISORDER_PAIRS, BLOB_GOOGLE_TLS, ' (ClientHello Google)');
  for (const slot of slots)
    yield {
      family: 'fake',
      name: `fake (ClientHello Google), ${slot.label}`,
      args: [desync(`fake:blob=${BLOB_GOOGLE_TLS}:${slot.param}:${repeats}`)],
      ...none,
    };
  for (const func of ['multisplit', 'multidisorder'])
    for (const pos of ALL_TLS_SPLITS)
      yield {
        family: 'split',
        name: `${func}, позиция ${posLabel(pos)}`,
        args: [desync(`${func}:pos=${pos}`)],
        ...none,
      };
  for (const slot of slots)
    for (const form of tlsFakeForms(slot.param))
      yield { family: 'fake', name: `fake (${form.label}), ${slot.label}`, args: form.args, ...none };
  for (const func of ['fakedsplit', 'fakeddisorder'])
    for (const slot of slots)
      for (const pos of ALL_FAKED_SPLITS)
        yield {
          family: 'faked',
          name: `${func} ${posLabel(pos)}, ${slot.label}`,
          args: [desync(`${func}:pos=${pos}:${slot.param}:${repeats}`)],
          ...none,
        };
  for (const slot of slots)
    for (const { label, spec } of hostfakeSpecs(slot.param))
      yield { family: 'hostfake', name: `hostfakesplit ${label}, ${slot.label}`, args: [desync(spec)], ...none };
  for (const func of ['multisplit', 'multidisorder'])
    for (const slot of slots)
      for (const pos of ALL_FAKED_SPLITS)
        for (const form of tlsFakeForms(slot.param))
          yield {
            family: 'fake-split',
            name: `fake (${form.label}) + ${func} ${posLabel(pos)}, ${slot.label}`,
            args: [...form.args, desync(`${func}:pos=${pos}`)],
            ...none,
          };
  yield* seqovlExtended(ALL_SEQOVL_SPLITS, ALL_SEQOVL_DISORDER_PAIRS, BLOB_FAKE_TLS);
  for (const count of ALL_TCPSEG_REPEATS)
    for (const pos of ['0,1', '0,midsld'])
      yield {
        family: 'tcpseg',
        name: `Начало пакета ×${count}, ${pos}`,
        args: [desync(`tcpseg:pos=${pos}:ip_id=rnd:repeats=${count}`)],
        ...none,
      };
  for (const func of ['fakedsplit', 'fakeddisorder'])
    for (const slot of slots)
      for (const pos of ALL_FAKED_SPLITS)
        for (const form of tlsFakeForms(slot.param))
          yield {
            family: 'fake-faked',
            name: `fake (${form.label}) + ${func} ${posLabel(pos)}, ${slot.label}`,
            args: [...form.args, desync(`${func}:pos=${pos}:${slot.param}`)],
            ...none,
          };
  for (const slot of slots)
    for (const { label, spec } of hostfakeSpecs(slot.param))
      yield {
        family: 'fake-hostfake',
        name: `fake + hostfakesplit ${label}, ${slot.label}`,
        args: [desync(`fake:blob=${BLOB_FAKE_TLS}:${slot.param}:${repeats}`), desync(spec)],
        ...none,
      };
}

/** 23-seqovl.sh without the pattern modifications that need Lua code: the `tcpseg`, `multisplit` and `multidisorder` forms. */
function* seqovlExtended(
  splits: readonly string[],
  pairs: ReadonlyArray<readonly [string, string]>,
  blob: string,
  suffix = '',
): Generator<Draft> {
  const none = { fast: false } as const;
  const pattern = `seqovl=#${blob}:seqovl_pattern=${blob}`;
  yield {
    family: 'seqovl',
    name: 'tcpseg + seqovl',
    args: [desync('tcpseg:pos=0,-1:seqovl=1'), desync('drop')],
    ...none,
  };
  yield {
    family: 'seqovl',
    name: `tcpseg + seqovl с образцом${suffix}`,
    args: [desync(`tcpseg:pos=0,-1:${pattern}`), desync('drop')],
    ...none,
  };
  for (const pos of splits) {
    yield {
      family: 'seqovl',
      name: `multisplit + seqovl, позиция ${pos}`,
      args: [desync(`multisplit:pos=${pos}:seqovl=1`)],
      ...none,
    };
    yield {
      family: 'seqovl',
      name: `multisplit + seqovl с образцом${suffix}, позиция ${pos}`,
      args: [desync(`multisplit:pos=${pos}:${pattern}`)],
      ...none,
    };
  }
  for (const [first, second] of pairs) {
    yield {
      family: 'seqovl',
      name: `multidisorder + seqovl, позиция ${second}`,
      args: [desync(`multidisorder:pos=${second}:seqovl=${first}`)],
      ...none,
    };
    yield {
      family: 'seqovl',
      name: `multidisorder + seqovl с образцом${suffix}, позиция ${second}`,
      args: [desync(`multidisorder:pos=${second}:seqovl=${first}:seqovl_pattern=${blob}`)],
      ...none,
    };
  }
}

function* extendedHttp(): Generator<Draft> {
  const slots = fullSlots();
  const none = { fast: false } as const;
  for (const slot of slots)
    for (const form of httpFakeForms(slot.param))
      yield { family: 'fake', name: `HTTP: fake (${form.label}), ${slot.label}`, args: form.args, ...none };
  for (const func of ['fakedsplit', 'fakeddisorder'])
    for (const slot of slots)
      for (const pos of HTTP_SPLIT_POSITIONS)
        yield {
          family: 'faked',
          name: `HTTP: ${func} ${pos}, ${slot.label}`,
          args: [desync(`${func}:pos=${pos}:${slot.param}:${repeats}`)],
          ...none,
        };
  for (const slot of slots)
    for (const { label, spec } of hostfakeSpecs(slot.param))
      yield { family: 'hostfake', name: `HTTP: hostfakesplit ${label}, ${slot.label}`, args: [desync(spec)], ...none };
  for (const func of ['multisplit', 'multidisorder'])
    for (const slot of slots)
      for (const pos of HTTP_SPLIT_POSITIONS)
        for (const form of httpFakeForms(slot.param))
          yield {
            family: 'fake-split',
            name: `HTTP: fake (${form.label}) + ${func} ${pos}, ${slot.label}`,
            args: [...form.args, desync(`${func}:pos=${pos}`)],
            ...none,
          };
  yield* seqovlExtended(HTTP_SEQOVL_SPLITS, HTTP_SEQOVL_DISORDER_PAIRS, BLOB_FAKE_HTTP);
  for (const count of ALL_TCPSEG_REPEATS)
    for (const pos of HTTP_TCPSEG_POSITIONS)
      yield {
        family: 'tcpseg',
        name: `HTTP: начало пакета ×${count}, ${pos}`,
        args: [desync(`tcpseg:pos=${pos}:ip_id=rnd:repeats=${count}`)],
        ...none,
      };
  for (const func of ['fakedsplit', 'fakeddisorder'])
    for (const slot of slots)
      for (const pos of HTTP_SPLIT_POSITIONS)
        for (const form of httpFakeForms(slot.param))
          yield {
            family: 'fake-faked',
            name: `HTTP: fake (${form.label}) + ${func} ${pos}, ${slot.label}`,
            args: [...form.args, desync(`${func}:pos=${pos}:${slot.param}:${repeats}`)],
            ...none,
          };
  for (const slot of slots)
    for (const { label, spec } of hostfakeSpecs(slot.param))
      yield {
        family: 'fake-hostfake',
        name: `HTTP: fake + hostfakesplit ${label}, ${slot.label}`,
        args: [desync(`fake:blob=${BLOB_FAKE_HTTP}:${slot.param}:${repeats}`), desync(spec)],
        ...none,
      };
  for (const urp of OOB_URGENT_POINTERS)
    yield {
      family: 'oob',
      name: `HTTP: срочные данные (OOB), urp ${urp}`,
      args: ['--in-range=-s1', desync(`oob:urp=${urp}`)],
      ...none,
    };
}

const EXTENDED: Record<CandidateProtocol, () => Generator<Draft>> = {
  tls: extendedTls,
  http: extendedHttp,
  quic: function* () {
    // 90-quic.sh is already complete in the core (the IPv6-only header variants need an IPv6 test);
    // the extra candidates use the real Google QUIC Initial of the zapret2 release instead of fake_default_quic.
    for (const count of QUIC_FAKE_REPEATS)
      yield {
        family: 'quic-fake',
        name: `QUIC: fake (Initial Google) ×${count}`,
        args: [desync(`fake:blob=${BLOB_GOOGLE_QUIC}:repeats=${count}`)],
        fast: false,
      };
  },
};

const SOURCES: Record<CandidateProtocol, () => Generator<Draft>> = { tls: allTls, http: allHttp, quic: allQuic };

export interface GenerateOptions {
  /** Which profile the candidates are for; TLS by default. */
  protocol?: CandidateProtocol;
  /** `fast` (default): the prioritised subset; `full`: the subset first, then everything else. */
  mode?: SearchMode;
  /** Maximum number of candidates; defaults to AUTO_STRATEGY_MAX_CANDIDATES. */
  limit?: number;
  /** Candidate ids that must not appear in the result (for instance, a strategy that was already tried). */
  exclude?: ReadonlySet<string>;
}

/** Candidates of one protocol in search order (deduplicated), without a limit. */
function ordered(protocol: CandidateProtocol, mode: SearchMode): AutoCandidate[] {
  const seen = new Set<string>();
  const all: AutoCandidate[] = [];
  // The core first: a candidate the extended lists repeat keeps its core place, flags and name.
  for (const [source, extended] of [
    [SOURCES[protocol], false],
    [mode === 'full' ? EXTENDED[protocol] : null, true],
  ] as const) {
    if (!source) continue;
    for (const draft of source()) {
      const id = candidateId(draft.args, protocol);
      if (seen.has(id)) continue;
      seen.add(id);
      all.push({ id, protocol, ...draft, extended });
    }
  }
  const fast = all.filter((candidate) => candidate.fast);
  if (mode === 'fast') return fast;
  const rest = all.filter((candidate) => !candidate.fast);
  return [
    ...fast,
    ...rest.filter((candidate) => !candidate.extended),
    ...rest.filter((candidate) => candidate.extended),
  ];
}

/** Candidates in search order. Deterministic: the same call always returns the same list. */
export function generateCandidates(options: GenerateOptions = {}): AutoCandidate[] {
  const limit = Math.max(0, Math.floor(options.limit ?? AUTO_STRATEGY_MAX_CANDIDATES));
  const exclude = options.exclude;
  return ordered(options.protocol ?? 'tls', options.mode ?? 'fast')
    .filter((candidate) => !exclude?.has(candidate.id))
    .slice(0, limit);
}

/** The whole list of one protocol without a limit; the allowlist is built from it. */
export function allCandidateList(protocol: CandidateProtocol = 'tls'): AutoCandidate[] {
  return generateCandidates({ protocol, mode: 'full', limit: Number.MAX_SAFE_INTEGER });
}
