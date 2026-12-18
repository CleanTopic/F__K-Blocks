import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTO_STRATEGY_MAX_CANDIDATES, ZAPRET2_VERSION } from '../../shared/config';
import {
  allCandidateList,
  candidateId,
  findCandidate,
  generateCandidates,
  isAllowedDesyncArgs,
  matchesArgumentGrammar,
} from './index';

const fixed = (family: string) => generateCandidates({ limit: 1000 }).filter((c) => c.family === family);

describe('generateCandidates', () => {
  it('is deterministic: the same call returns the same list', () => {
    expect(generateCandidates()).toEqual(generateCandidates());
    expect(allCandidateList().map((c) => c.id)).toEqual(allCandidateList().map((c) => c.id));
  });

  it('keeps the blockcheck2 order of families', () => {
    const families = [...new Set(allCandidateList().map((c) => c.family))];
    // 15-misc, 17-oob, 20-multi, 23-seqovl, 25-fake, 30-faked, 35-hostfake, 50-fake-multi
    expect(families).toEqual(['tcpseg', 'oob', 'split', 'seqovl', 'fake', 'faked', 'hostfake', 'fake-split']);
  });

  it('starts with the cheap tcpseg tests and tries multisplit before multidisorder', () => {
    const [first] = allCandidateList();
    expect(first.args).toEqual(['--lua-desync=tcpseg:pos=0,1:ip_id=rnd:repeats=1']);
    const split = fixed('split').map((c) => c.args[0].split(':')[0]);
    expect(split.indexOf('--lua-desync=multisplit')).toBeLessThan(split.indexOf('--lua-desync=multidisorder'));
    expect(split.slice(0, 6).every((item) => item === '--lua-desync=multisplit')).toBe(true);
  });

  it('inside the fake family goes fixed TTLs, then foolings, then automatic TTLs', () => {
    const slots = fixed('fake')
      .filter((c) => c.args[0].includes('blob=fake_default_tls') && !c.args[0].includes('tls_mod'))
      .map((c) => c.name);
    expect(slots[0]).toBe('fake, TTL 3');
    const firstFooling = slots.findIndex((name) => name === 'fake, tcp_md5');
    const firstAuto = slots.findIndex((name) => name.startsWith('fake, автоTTL'));
    expect(slots.findIndex((name) => name === 'fake, TTL 8')).toBeLessThan(firstFooling);
    expect(firstFooling).toBeLessThan(firstAuto);
  });

  it('sets the TTL for both IP versions so a fake never leaks over IPv6', () => {
    for (const candidate of fixed('fake').filter((c) => c.args[0].includes('_ttl='))) {
      expect(candidate.args[0]).toMatch(/ip_ttl=(\d+):ip6_ttl=\1:/);
    }
  });

  it('respects the limit and the default cap', () => {
    expect(generateCandidates({ limit: 5 })).toHaveLength(5);
    expect(generateCandidates({ limit: 0 })).toHaveLength(0);
    expect(generateCandidates({ limit: -3 })).toHaveLength(0);
    expect(generateCandidates().length).toBe(Math.min(AUTO_STRATEGY_MAX_CANDIDATES, allCandidateList().length));
    expect(generateCandidates({ limit: 5 })).toEqual(allCandidateList().slice(0, 5));
  });

  it('keeps the whole list close to the planned size', () => {
    // About 110 candidates: with 4-6 s each this is the 8-10 minute budget of AUTO_STRATEGY_TIMEOUT_MS.
    expect(allCandidateList().length).toBeGreaterThan(80);
    expect(allCandidateList().length).toBeLessThanOrEqual(AUTO_STRATEGY_MAX_CANDIDATES);
  });

  it('skips excluded ids without reordering the rest', () => {
    const all = allCandidateList();
    const skipped = new Set([all[1].id, all[3].id]);
    expect(generateCandidates({ exclude: skipped, limit: 4 }).map((c) => c.id)).toEqual([
      all[0].id,
      all[2].id,
      all[4].id,
      all[5].id,
    ]);
  });

  it('gives every candidate a unique stable id and a non-empty name', () => {
    const all = allCandidateList();
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    for (const candidate of all) {
      expect(candidate.id).toMatch(/^auto-[0-9a-f]{8}$/);
      expect(candidate.id).toBe(candidateId(candidate.args));
      expect(candidate.name.length).toBeGreaterThan(0);
      expect(candidate.name.length).toBeLessThanOrEqual(60);
    }
    // Pinned: ids are stored in the preferences, a change here would orphan them.
    expect(allCandidateList()[0].id).toBe('auto-1cf8dd97');
  });
});

describe('allowlist', () => {
  it('uses only the two allowed flags and a fixed alphabet', () => {
    for (const candidate of allCandidateList()) {
      expect(matchesArgumentGrammar(candidate.args)).toBe(true);
      for (const arg of candidate.args) {
        expect(arg).toMatch(/^--(?:lua-desync|in-range)=[A-Za-z0-9_=:,.+#-]+$/);
        expect(arg).not.toMatch(/[\s"'`$;&|<>\\]/);
      }
    }
  });

  it('never references files, hostlists or user values', () => {
    for (const candidate of allCandidateList()) {
      for (const arg of candidate.args) {
        expect(arg).not.toMatch(/@|\/|hostlist|ipset|lua-init|blob=@|\.lua|\.txt|\.bin/i);
      }
    }
  });

  it('only references the blobs of the bundled library and the inline zero blob', () => {
    const blobs = new Set<string>();
    for (const candidate of allCandidateList())
      for (const arg of candidate.args)
        for (const match of arg.matchAll(/(?:blob|seqovl_pattern)=([^:]+)/g)) blobs.add(match[1]);
    expect([...blobs].sort()).toEqual(['0x00000000', 'fake_default_tls']);
  });

  it('accepts exactly the generated argument lists', () => {
    for (const candidate of allCandidateList()) {
      expect(isAllowedDesyncArgs(candidate.args)).toBe(true);
      expect(findCandidate(candidate.args)?.id).toBe(candidate.id);
    }
  });

  it.each([
    ['empty', []],
    ['not an array', '--lua-desync=fake'],
    ['unknown function', ['--lua-desync=exec:cmd=calc']],
    ['extra flag', ['--lua-desync=multisplit:pos=midsld', '--hostlist=C:\\x.txt']],
    ['injected flag in a value', ['--lua-desync=multisplit:pos=midsld --debug']],
    ['unknown value of a known function', ['--lua-desync=multisplit:pos=7']],
    ['lua init', ['--lua-init=@evil.lua']],
    ['non-string element', [42]],
    ['a known candidate with an appended argument', [...allCandidateList()[0].args, '--lua-desync=drop']],
  ])('rejects %s', (_name, args) => {
    expect(isAllowedDesyncArgs(args)).toBe(false);
    expect(findCandidate(args)).toBeNull();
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
