/**
 * Value sets of the automatic strategy search.
 *
 * Ported from blockcheck2 of zapret2 (https://github.com/bol-van/zapret2, MIT License,
 * Copyright (c) 2016-2026 bol-van), files blockcheck2.d/standard/def.inc and 15-misc.sh ... 60-fake-hostfake.sh
 * at the commit that matches resources/zapret2/provenance.json. blockcheck2 itself is a shell script that needs
 * bash and curl; only its search order and its parameter values are reused here. See docs/auto-strategy.md.
 *
 * The unprefixed lists below are subsets of the blockcheck2 lists, in the same relative order: the "core" of the
 * search (about a hundred and sixty TLS candidates), whose ids are stored in preferences. The `FAST_*` subsets are the
 * quick mode (about forty per protocol). The `ALL_*` lists at the end are the complete blockcheck2 lists; the full
 * mode tries what they add after the core. All values are fixed literals: no user input ever reaches winws2 arguments.
 */

export const BLOCKCHECK_SOURCE = {
  repository: 'https://github.com/bol-van/zapret2',
  license: 'MIT',
  copyright: 'Copyright (c) 2016-2026 bol-van',
} as const;

/** Split positions for TLS ClientHello (20-multi.sh: '2 1 sniext+1 sniext+4 host+1 midsld 1,midsld 1,midsld,1220 ...'). */
export const SPLIT_POSITIONS = ['2', 'sniext+1', 'host+1', 'midsld', '1,midsld', '1,midsld,1220'] as const;

/** 15-misc.sh: tcpseg repeats (blockcheck2: 1 20 100 260; the flooding values are left out). */
export const TCPSEG_REPEATS = [1, 20] as const;

/** 17-oob.sh: urgent-pointer positions, unchanged. */
export const OOB_URGENT_POINTERS = ['b', '0', '2', 'midsld'] as const;

/** 23-seqovl.sh: multisplit positions combined with seqovl (blockcheck2: 10, 10,sniext+1, 10,sniext+4, 10,midsld). */
export const SEQOVL_SPLITS = ['10', '10,midsld'] as const;
/** 23-seqovl.sh: multidisorder `pos=<second>:seqovl=<first>` pairs (subset). */
export const SEQOVL_DISORDER_PAIRS = [
  ['1', '2'],
  ['midsld-1', 'midsld'],
  ['sniext', 'sniext+1'],
] as const;

/** def.inc MIN_TTL..MAX_TTL = 1..12; subset. Used by the single-fake families only (fake, fakedsplit/fakeddisorder). */
export const FIXED_TTLS = [3, 4, 6, 8] as const;
/** def.inc FOOLINGS46_TCP (the part shared by IPv4 and IPv6), subset and in the same order. */
export const TCP_FOOLINGS = ['tcp_md5', 'badsum', 'tcp_seq=-3000', 'tcp_ack=-66000:tcp_ts_up', 'tcp_ts=-1000'] as const;
/** Quick mode: the fixed TTLs, foolings and automatic TTL deltas tried first (a heuristic, see docs/auto-strategy.md). */
export const FAST_TTLS = [4, 8] as const;
export const FAST_FOOLINGS = ['tcp_md5', 'badsum'] as const;
export const FAST_AUTOTTL_DELTAS = [2, 3] as const;
/** Quick mode: split positions of 20-multi.sh for TLS. */
export const FAST_SPLIT_POSITIONS = ['2', 'sniext+1', 'midsld', '1,midsld'] as const;

/** def.inc MIN_AUTOTTL_DELTA..MAX_AUTOTTL_DELTA = 1..5; subset. Written as `-delta,3-20`, as in blockcheck2. */
export const AUTOTTL_DELTAS = [2, 3] as const;
export const AUTOTTL_RANGE = '3-20';

/** def.inc FAKE_REPEATS. */
export const FAKE_REPEATS = 1;

/** 30-faked.sh: split position of fakedsplit / fakeddisorder (blockcheck2 tries nine; one position is kept). */
export const FAKED_SPLIT = 'midsld';
/** 50-fake-multi.sh: split position of fake + multisplit / multidisorder. */
export const FAKE_MULTI_SPLIT = 'midsld';
/** 35-hostfake.sh: `midhost=` value of the second hostfakesplit variant. */
export const HOSTFAKE_MIDHOST = 'midsld';

/** Built-in blob of zapret-lib.lua v1.0.4 and an inline all-zero blob; the only blobs candidates may reference. */
export const BLOB_FAKE_TLS = 'fake_default_tls';
export const BLOB_ZERO = '0x00000000';

/** 35-hostfake.sh: `disorder_after` variant of hostfakesplit (kept for the plain variant only). */
export const HOSTFAKE_DISORDER = 'disorder_after';

/** Built-in blobs of the engine for the other two protocols (the same set as for TLS: nothing from files). */
export const BLOB_FAKE_HTTP = 'fake_default_http';
export const BLOB_FAKE_QUIC = 'fake_default_quic';

/** 10-http-basic.sh, unchanged (the `http_*` functions of zapret-antidpi.lua). */
export const HTTP_BASIC = [
  'http_hostcase',
  'http_hostcase:spell=hoSt',
  'http_domcase',
  'http_methodeol',
  'http_unixeol',
] as const;
/** 15-misc.sh, HTTP: tcpseg positions (repeats 1 and 20 as for TLS). */
export const HTTP_TCPSEG_POSITIONS = ['0,method+2', '0,midsld'] as const;
/** 20-multi.sh, HTTP: `method+2 midsld method+2,midsld`, unchanged. */
export const HTTP_SPLIT_POSITIONS = ['method+2', 'midsld', 'method+2,midsld'] as const;
/** Quick mode: the HTTP split positions tried first. */
export const FAST_HTTP_SPLIT_POSITIONS = ['method+2', 'midsld'] as const;
/** 30-faked.sh / 50-fake-multi.sh, HTTP: one of the three split positions. */
export const HTTP_FAKED_SPLIT = 'midsld';

/** 90-quic.sh: `fake` repeats, unchanged. */
export const QUIC_FAKE_REPEATS = [1, 2, 5, 10, 20] as const;
/** 90-quic.sh: UDP fragment positions for `send:ipfrag:ipfrag_pos_udp=`, unchanged. */
export const QUIC_IPFRAG_POSITIONS = [8, 16, 32, 64] as const;

// ------------------------------------------------------------------------------------ complete blockcheck2 lists

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** def.inc MIN_TTL..MAX_TTL. */
export const ALL_TTLS: readonly number[] = range(1, 12);
/** def.inc FOOLINGS46_TCP (the IPv6-only header foolings need an IPv6 test and are not part of it). */
export const ALL_FOOLINGS = [
  'tcp_md5',
  'badsum',
  'tcp_seq=-3000',
  'tcp_seq=1000000',
  'tcp_ack=-66000:tcp_ts_up',
  'tcp_ts=-1000',
  'tcp_flags_unset=ACK',
  'tcp_flags_set=SYN',
] as const;
/** def.inc MIN_AUTOTTL_DELTA..MAX_AUTOTTL_DELTA. */
export const ALL_AUTOTTL_DELTAS: readonly number[] = range(1, 5);

/** 20-multi.sh, TLS. */
export const ALL_TLS_SPLITS = [
  '2',
  '1',
  'sniext+1',
  'sniext+4',
  'host+1',
  'midsld',
  '1,midsld',
  '1,midsld,1220',
  '1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1',
] as const;
/** 30-faked.sh, 50-fake-multi.sh, 55-fake-faked.sh: the same list without `1,midsld,1220`. */
export const ALL_FAKED_SPLITS = ALL_TLS_SPLITS.filter((pos) => pos !== '1,midsld,1220');
/** 15-misc.sh. */
export const ALL_TCPSEG_REPEATS = [1, 20, 100, 260] as const;
/** 23-seqovl.sh, TLS. */
export const ALL_SEQOVL_SPLITS = ['10', '10,sniext+1', '10,sniext+4', '10,midsld'] as const;
export const ALL_SEQOVL_DISORDER_PAIRS = [
  ['1', '2'],
  ['sniext', 'sniext+1'],
  ['sniext+3', 'sniext+4'],
  ['midsld-1', 'midsld'],
  ['1', '2,midsld'],
] as const;
/** 23-seqovl.sh, HTTP. */
export const HTTP_SEQOVL_SPLITS = ['method+2', 'method+2,midsld'] as const;
export const HTTP_SEQOVL_DISORDER_PAIRS = [
  ['method+1', 'method+2'],
  ['midsld-1', 'midsld'],
  ['method+1', 'method+2,midsld'],
] as const;
/** 35-hostfake.sh and 60-fake-hostfake.sh: the optional parts of `hostfakesplit`, each with and without `disorder_after`. */
export const HOSTFAKE_VARIANTS = [
  '',
  'nofake1:',
  'nofake2:',
  `midhost=${HOSTFAKE_MIDHOST}:`,
  `nofake1:midhost=${HOSTFAKE_MIDHOST}:`,
  `nofake2:midhost=${HOSTFAKE_MIDHOST}:`,
] as const;
