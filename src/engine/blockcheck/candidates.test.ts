import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTO_STRATEGY_BUDGETS, AUTO_STRATEGY_MAX_CANDIDATES, ZAPRET2_VERSION } from '../../shared/config';
import {
  allCandidateList,
  CANDIDATE_PROTOCOLS,
  candidateId,
  composeStrategy,
  findCandidate,
  generateCandidates,
  isAllowedDesyncArgs,
  matchesArgumentGrammar,
  resolveStoredStrategy,
  type AutoCandidate,
  type CandidateProtocol,
} from './index';

const full = (protocol: CandidateProtocol = 'tls') => generateCandidates({ protocol, mode: 'full', limit: 10_000 });
const fast = (protocol: CandidateProtocol = 'tls') => generateCandidates({ protocol, mode: 'fast', limit: 10_000 });
const family = (protocol: CandidateProtocol, name: string) => full(protocol).filter((c) => c.family === name);

describe('generateCandidates', () => {
  it('is deterministic: the same call returns the same list', () => {
    for (const protocol of CANDIDATE_PROTOCOLS) {
      expect(generateCandidates({ protocol })).toEqual(generateCandidates({ protocol }));
      expect(full(protocol).map((c) => c.id)).toEqual(full(protocol).map((c) => c.id));
    }
  });

  it('defaults to the quick TLS list', () => {
    expect(generateCandidates()).toEqual(fast('tls'));
    expect(allCandidateList()).toEqual(full('tls'));
  });

  it('counts: quick mode is a small prioritised subset, full mode is everything', () => {
    expect([fast('tls').length, full('tls').length]).toEqual([46, 160]);
    expect([fast('http').length, full('http').length]).toEqual([23, 87]);
    expect([fast('quic').length, full('quic').length]).toEqual([5 + 2, 5 + 4 + 4]);
    for (const protocol of CANDIDATE_PROTOCOLS)
      expect(full(protocol).length).toBeLessThanOrEqual(AUTO_STRATEGY_MAX_CANDIDATES);
  });

  it('puts the quick subset first in full mode, in the same order', () => {
    for (const protocol of CANDIDATE_PROTOCOLS) {
      const quick = fast(protocol).map((c) => c.id);
      expect(
        full(protocol)
          .slice(0, quick.length)
          .map((c) => c.id),
      ).toEqual(quick);
      expect(fast(protocol).every((c) => c.fast)).toBe(true);
      expect(
        full(protocol)
          .slice(quick.length)
          .every((c) => !c.fast),
      ).toBe(true);
    }
  });

  it('tries the prioritised TLS families first and the rarely useful ones last', () => {
    const families = [...new Set(fast('tls').map((c) => c.family))];
    expect(families).toEqual(['split', 'fake', 'faked', 'hostfake', 'fake-split', 'seqovl', 'tcpseg']);
    const all = [...new Set(full('tls').map((c) => c.family))];
    // Quick part first, then the rest: oob (cannot use hostlists, see candidates.ts) never in quick mode.
    expect(all.at(-1)).toBe('oob');
    expect(fast('tls').some((c) => c.family === 'oob')).toBe(false);
    expect(all).toContain('fake-faked');
    expect(all).toContain('fake-hostfake');
  });

  it('keeps the blockcheck2 order inside a family: multisplit before multidisorder, fixed TTLs before foolings before autottl', () => {
    const funcs = (list: AutoCandidate[]) => list.map((c) => c.args[0].split(':')[0]);
    for (const part of [fast('tls'), full('tls').filter((c) => !c.fast)]) {
      const split = funcs(part.filter((c) => c.family === 'split'));
      expect(split.indexOf('--lua-desync=multisplit')).toBeLessThan(split.indexOf('--lua-desync=multidisorder'));
      const names = part
        .filter(
          (c) => c.family === 'fake' && c.args[0].includes('blob=fake_default_tls') && !c.args[0].includes('tls_mod'),
        )
        .map((c) => c.name);
      const rank = (name: string) =>
        name.includes('TTL ') && !name.includes('авто') ? 0 : name.includes('авто') ? 2 : 1;
      expect(names.map(rank)).toEqual([...names.map(rank)].sort());
    }
    expect(fast('tls').find((c) => c.family === 'fake')?.name).toBe('fake, TTL 4');
  });

  it('sets the TTL for both IP versions so a fake never leaks over IPv6', () => {
    for (const candidate of full('tls').filter((c) => c.args[0].includes('_ttl='))) {
      expect(candidate.args[0]).toMatch(/ip_ttl=(\d+):ip6_ttl=\1:/);
    }
  });

  it('respects the limit and exclusions', () => {
    expect(generateCandidates({ limit: 5 })).toHaveLength(5);
    expect(generateCandidates({ limit: 0 })).toHaveLength(0);
    expect(generateCandidates({ limit: -3 })).toHaveLength(0);
    expect(generateCandidates({ mode: 'full' }).length).toBe(
      Math.min(AUTO_STRATEGY_MAX_CANDIDATES, full('tls').length),
    );
    const all = full('tls');
    const skipped = new Set([all[1].id, all[3].id]);
    expect(generateCandidates({ mode: 'full', exclude: skipped, limit: 4 }).map((c) => c.id)).toEqual([
      all[0].id,
      all[2].id,
      all[4].id,
      all[5].id,
    ]);
  });

  it('gives every candidate a unique stable id, a protocol and a short name', () => {
    for (const protocol of CANDIDATE_PROTOCOLS) {
      const all = full(protocol);
      expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
      for (const candidate of all) {
        expect(candidate.id).toMatch(/^auto-[0-9a-f]{8}$/);
        expect(candidate.id).toBe(candidateId(candidate.args, protocol));
        expect(candidate.protocol).toBe(protocol);
        expect(candidate.name.length).toBeGreaterThan(0);
        expect(candidate.name.length).toBeLessThanOrEqual(60);
      }
    }
  });

  it('ids of different protocols never collide, even for identical arguments', () => {
    const ids = CANDIDATE_PROTOCOLS.flatMap((protocol) => full(protocol).map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(candidateId(['--lua-desync=multisplit:pos=midsld'], 'http')).not.toBe(
      candidateId(['--lua-desync=multisplit:pos=midsld'], 'tls'),
    );
  });

  it('keeps the ids of the first (TLS-only) version of the search valid', () => {
    const legacy = JSON.parse(
      readFileSync(path.join(__dirname, 'fixtures', 'v1-tls-candidates.json'), 'utf8'),
    ) as Array<{ id: string; args: string[] }>;
    expect(legacy).toHaveLength(111);
    const current = new Map(full('tls').map((c) => [c.id, c] as const));
    for (const old of legacy) {
      expect(current.get(old.id)?.args, old.id).toEqual(old.args);
      expect(findCandidate(old.args)?.id).toBe(old.id);
    }
    // Pinned: ids are stored in the preferences, a change here would orphan them.
    expect(legacy[0].id).toBe('auto-1cf8dd97');
    expect(full('tls').some((c) => c.id === 'auto-1cf8dd97')).toBe(true);
  });

  it('keeps the time estimates honest: quick mode fits its budget at 6 s a candidate, full mode at 9 s', () => {
    const second = 1000;
    expect(fast('tls').length * 6 * second).toBeLessThan(AUTO_STRATEGY_BUDGETS.fast.tlsMs);
    expect(full('tls').length * 9 * second).toBeLessThan(AUTO_STRATEGY_BUDGETS.full.tlsMs);
    expect(fast('http').length * 6 * second).toBeLessThan(AUTO_STRATEGY_BUDGETS.fast.httpMs);
    expect(full('http').length * 6 * second).toBeLessThan(AUTO_STRATEGY_BUDGETS.full.httpMs);
    expect(fast('quic').length * 6 * second).toBeLessThan(AUTO_STRATEGY_BUDGETS.fast.quicMs);
    expect(full('quic').length * 6 * second).toBeLessThan(AUTO_STRATEGY_BUDGETS.full.quicMs);
  });
});

describe('HTTP candidates', () => {
  it('follow 10-http-basic, 20-multi, 25-fake, 30-faked, 35-hostfake, 50-fake-multi and 15-misc with their own values', () => {
    const args = (name: string) => family('http', name).map((c) => c.args.join(' '));
    expect(args('http-basic')).toEqual([
      '--lua-desync=http_hostcase',
      '--lua-desync=http_hostcase:spell=hoSt',
      '--lua-desync=http_domcase',
      '--lua-desync=http_methodeol',
      '--lua-desync=http_unixeol',
    ]);
    expect(args('split').slice(0, 2)).toEqual([
      '--lua-desync=multisplit:pos=method+2',
      '--lua-desync=multisplit:pos=midsld',
    ]);
    expect(args('split')).toHaveLength(6);
    expect(args('split')).toContain('--lua-desync=multidisorder:pos=method+2,midsld');
    expect(args('tcpseg')).toContain('--lua-desync=tcpseg:pos=0,method+2:ip_id=rnd:repeats=1');
    expect(args('fake')).toContain('--lua-desync=fake:blob=fake_default_http:ip_ttl=3:ip6_ttl=3:repeats=1');
    expect(args('faked').length).toBe(22);
    expect(args('hostfake').length).toBe(14);
    expect(args('fake-split').length).toBe(14);
  });

  it('start with the cheap payload rewrites and never touch TLS-only values', () => {
    expect(
      fast('http')
        .slice(0, 5)
        .map((c) => c.family),
    ).toEqual(Array(5).fill('http-basic'));
    for (const candidate of full('http')) {
      expect(candidate.args.join(' ')).not.toMatch(
        /fake_default_tls|tls_mod|sniext|host\+1|midhost=.*sniext|--in-range/,
      );
    }
  });
});

describe('QUIC candidates', () => {
  it('follow 90-quic.sh: fake repeats 1,2,5,10,20, then IP fragmentation alone and after a fake', () => {
    expect(full('quic').map((c) => c.args.join(' '))).toEqual([
      ...[1, 2, 5, 10, 20].map((n) => `--lua-desync=fake:blob=fake_default_quic:repeats=${n}`),
      ...[8, 32, 16, 64].map((p) => `--lua-desync=send:ipfrag:ipfrag_pos_udp=${p} --lua-desync=drop`),
      ...[8, 16, 32, 64].map(
        (p) =>
          `--lua-desync=fake:blob=fake_default_quic:repeats=1 --lua-desync=send:ipfrag:ipfrag_pos_udp=${p} --lua-desync=drop`,
      ),
    ]);
  });
});

describe('extended families', () => {
  it('fake-faked and fake-hostfake chains repeat the fooling in both steps, as 55 and 60 do', () => {
    for (const candidate of family('tls', 'fake-faked')) {
      const [fake, split] = candidate.args;
      const fooling = fake.split(':').slice(2, -1).join(':');
      expect(split).toContain(fooling);
      expect(split).toMatch(/^--lua-desync=fakeddisorder:pos=midsld|^--lua-desync=fakedsplit:pos=midsld/);
    }
    expect(family('tls', 'fake-faked')).toHaveLength(14);
    expect(family('tls', 'fake-hostfake')).toHaveLength(14);
    expect(family('tls', 'hostfake')).toHaveLength(14 + 21);
  });

  it('does not contain the phase-zero techniques that cannot work with hostlists', () => {
    for (const protocol of CANDIDATE_PROTOCOLS)
      for (const candidate of full(protocol)) {
        expect(candidate.args.join(' ')).not.toMatch(/syndata|wssize|payload=empty|pktmod|--wf-/);
      }
  });
});

describe('allowlist', () => {
  const everything = (): AutoCandidate[] => CANDIDATE_PROTOCOLS.flatMap((protocol) => full(protocol));

  it('uses only the two allowed flags and a fixed alphabet', () => {
    for (const candidate of everything()) {
      expect(matchesArgumentGrammar(candidate.args)).toBe(true);
      for (const arg of candidate.args) {
        expect(arg).toMatch(/^--(?:lua-desync|in-range)=[A-Za-z0-9_=:,.+#-]+$/);
        expect(arg).not.toMatch(/[\s"'`$;&|<>\\]/);
      }
    }
  });

  it('allows --in-range only in the OOB candidates', () => {
    for (const candidate of everything())
      expect(candidate.args.some((arg) => arg.startsWith('--in-range='))).toBe(candidate.family === 'oob');
  });

  it('never references files, hostlists or user values', () => {
    for (const candidate of everything()) {
      for (const arg of candidate.args) {
        expect(arg).not.toMatch(/@|\/|hostlist|ipset|lua-init|blob=@|\.lua|\.txt|\.bin/i);
      }
    }
  });

  it('only references the blobs of the bundled library and the inline zero blob', () => {
    const blobs = new Set<string>();
    for (const candidate of everything())
      for (const arg of candidate.args)
        for (const match of arg.matchAll(/(?:blob|seqovl_pattern)=([^:]+)/g)) blobs.add(match[1]);
    expect([...blobs].sort()).toEqual(['0x00000000', 'fake_default_http', 'fake_default_quic', 'fake_default_tls']);
  });

  it('accepts exactly the generated argument lists, each only for its own protocol', () => {
    for (const protocol of CANDIDATE_PROTOCOLS) {
      for (const candidate of full(protocol)) {
        expect(isAllowedDesyncArgs(candidate.args, protocol)).toBe(true);
        expect(findCandidate(candidate.args, protocol)?.id).toBe(candidate.id);
      }
    }
    // A TLS chain is not an HTTP chain and vice versa (the same arguments may exist in two lists).
    const tlsOnly = full('tls').find((c) => c.family === 'seqovl')!;
    expect(isAllowedDesyncArgs(tlsOnly.args, 'http')).toBe(false);
    const httpOnly = full('http').find((c) => c.family === 'http-basic')!;
    expect(isAllowedDesyncArgs(httpOnly.args, 'tls')).toBe(false);
    expect(isAllowedDesyncArgs(full('quic')[0].args, 'tls')).toBe(false);
    expect(isAllowedDesyncArgs(httpOnly.args, 'ftp' as CandidateProtocol)).toBe(false);
  });

  it.each([
    ['empty', []],
    ['not an array', '--lua-desync=fake'],
    ['unknown function', ['--lua-desync=exec:cmd=calc']],
    ['extra flag', ['--lua-desync=multisplit:pos=midsld', '--hostlist=C:\\x.txt']],
    ['injected flag in a value', ['--lua-desync=multisplit:pos=midsld --debug']],
    ['unknown value of a known function', ['--lua-desync=multisplit:pos=7']],
    ['lua init', ['--lua-init=@evil.lua']],
    ['payload override', ['--payload=empty', '--lua-desync=pktmod:ip_ttl=1']],
    ['wide filter', ['--wf-tcp-empty=1']],
    ['non-string element', [42]],
    ['a known candidate with an appended argument', [...full('tls')[0].args, '--lua-desync=drop']],
  ])('rejects %s', (_name, args) => {
    for (const protocol of CANDIDATE_PROTOCOLS) {
      expect(isAllowedDesyncArgs(args, protocol)).toBe(false);
      expect(findCandidate(args, protocol)).toBeNull();
    }
  });
});

describe('composed strategies', () => {
  const tls = full('tls')[0];
  const http = full('http')[0];
  const quic = full('quic')[0];

  it('keeps the TLS id when nothing else changed, and derives a new one otherwise', () => {
    expect(composeStrategy({ tls, http: null, quic: null })).toMatchObject({ id: tls.id, name: tls.name });
    const withHttp = composeStrategy({ tls, http, quic: null });
    const withBoth = composeStrategy({ tls, http, quic });
    expect(withHttp.id).toMatch(/^auto-[0-9a-f]{8}$/);
    expect(new Set([tls.id, withHttp.id, withBoth.id]).size).toBe(3);
    expect(withBoth.name).toBe(`${tls.name} + ${http.name} + ${quic.name}`);
  });

  it('resolves stored chains only when each is a candidate of its own protocol', () => {
    expect(resolveStoredStrategy({ args: tls.args })?.id).toBe(tls.id);
    expect(resolveStoredStrategy({ args: tls.args, httpArgs: null, quicArgs: undefined })?.id).toBe(tls.id);
    expect(resolveStoredStrategy({ args: tls.args, httpArgs: http.args, quicArgs: quic.args })?.id).toBe(
      composeStrategy({ tls, http, quic }).id,
    );
    expect(resolveStoredStrategy({})).toBeNull();
    expect(resolveStoredStrategy({ args: http.args })).toBeNull(); // an HTTP chain is not a TLS chain
    expect(resolveStoredStrategy({ args: tls.args, httpArgs: tls.args })).toBeNull();
    expect(resolveStoredStrategy({ args: tls.args, httpArgs: ['--lua-desync=exec:cmd=x'] })).toBeNull();
    expect(resolveStoredStrategy({ args: tls.args, quicArgs: http.args })).toBeNull();
    expect(resolveStoredStrategy({ args: tls.args, quicArgs: [] })).toBeNull();
  });
});

describe('provenance', () => {
  it('ZAPRET2_VERSION matches the bundled zapret2', () => {
    const provenance = JSON.parse(readFileSync(path.resolve('resources', 'zapret2', 'provenance.json'), 'utf8')) as {
      version: string;
    };
    expect(ZAPRET2_VERSION).toBe(provenance.version);
  });
});
