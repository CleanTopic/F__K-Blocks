/**
 * Value sets of the automatic strategy search.
 *
 * Ported from blockcheck2 of zapret2 (https://github.com/bol-van/zapret2, MIT License,
 * Copyright (c) 2016-2026 bol-van), files blockcheck2.d/standard/def.inc and 15-misc.sh ... 60-fake-hostfake.sh
 * at the commit that matches resources/zapret2/provenance.json. blockcheck2 itself is a shell script that needs
 * bash and curl; only its search order and its parameter values are reused here. See docs/auto-strategy.md.
 *
 * Every list below is a subset of the blockcheck2 list, in the same relative order. blockcheck2 would run
 * thousands of tests; the subsets keep one search to about a hundred candidates. All values are fixed
 * literals: no user input ever reaches winws2 arguments.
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
