import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DomainMemory } from './domain-memory';

describe('DomainMemory', () => {
  let dir: string;
  let file: string;
  let memory: DomainMemory;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fkb-memory-'));
    file = path.join(dir, 'domain-memory.json');
    memory = new DomainMemory(dir);
  });
  afterEach(async () => {
    await memory.flush();
    await rm(dir, { recursive: true, force: true });
  });

  it('only seeds confirmed names and forgets a failed strategy on NEXT', async () => {
    await memory.load();
    expect(memory.seedArgs()).toEqual([]);
    memory.observe('FKB_OK Site.Example 6');
    expect(memory.seedArgs()).toEqual(["--lua-init=fkb_seeds = {['site.example']=6}"]);
    const first = memory.flush();
    memory.observe('FKB_NEXT site.example 1');
    expect(memory.current('SITE.Example')).toBe(1);
    expect(memory.seedArgs()).toEqual([]);
    memory.confirm('other.example', 3);
    await Promise.all([first, memory.flush()]);
    expect(await readdir(dir)).toEqual(['domain-memory.json']);
    const restored = new DomainMemory(dir);
    await restored.load();
    expect(restored.current('site.example')).toBeUndefined();
    expect(restored.current('other.example')).toBe(3);
    expect(await readFile(file, 'utf8')).not.toContain('site.example');
  });

  it('rejects forged output, malformed DNS names and invalid strategy values from all sources', async () => {
    const names = [
      'example.com";x()',
      'host.com\n',
      '127.0.0.1',
      'a..b',
      'a-.com',
      'a_b.com',
      'localhost',
      'a.b/url',
      'a'.repeat(64) + '.net',
    ];
    await writeFile(
      file,
      JSON.stringify({ ...Object.fromEntries(names.map((name) => [name, 1])), 'bad.example': '3', 'bad2.example': 0 }),
    );
    await memory.load();
    for (const name of names) {
      memory.confirm(name, 1);
      memory.observe('FKB_OK ' + name + ' 3');
    }
    for (const n of [0, 7, NaN, 1.5, Infinity]) memory.confirm('bad.example', n);
    for (const line of ['prefix FKB_OK a.com 1', 'FKB_OK a.com 1 extra', 'FKB_OK a.com 10', 'FKB_NEXT a.com 0'])
      memory.observe(line);
    expect(memory.current('a.com')).toBeUndefined();
    expect(memory.seedArgs()).toEqual([]);
  });

  it('prioritizes validated overrides without changing the session or persisted successes', async () => {
    memory.confirm('a.example', 3);
    memory.confirm('b.example', 2);
    const temporary = new Map([
      ['A.example', 5],
      ['b.example', 8],
      ['evil.example";x()', 1],
      ['try.example', 4],
    ]);
    expect(memory.seedArgs(temporary)).toEqual([
      "--lua-init=fkb_seeds = {['a.example']=5;['try.example']=4;['b.example']=2}",
    ]);
    expect(memory.current('a.example')).toBe(3);
    expect(memory.current('try.example')).toBeUndefined();
    await memory.flush();
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ 'a.example': 3, 'b.example': 2 });
  });

  it('forgets a failed strategy in the session and after restart', async () => {
    memory.confirm('a.example', 3);
    await memory.flush();
    memory.forget('A.example');
    expect(memory.current('a.example')).toBeUndefined();
    await memory.flush();
    const restored = new DomainMemory(dir);
    await restored.load();
    expect(restored.seedArgs()).toEqual([]);
  });

  it('bounds cache and command length, recovers from malformed JSON', async () => {
    await writeFile(file, '{');
    await memory.load();
    const host = (i: number) => i + '.' + 'a'.repeat(63) + '.example';
    for (let i = 0; i < 130; i++) memory.confirm(host(i), 2);
    expect(memory.current(host(0))).toBeUndefined();
    expect(memory.current(host(129))).toBe(2);
    const arg = memory.seedArgs(new Map([['first.example', 1]]))[0];
    expect(arg).toContain('first.example');
    expect(arg.length + arg.split('"').length - 1 + 2).toBeLessThanOrEqual(8192);
    expect(memory.seedArgs()[0]).toContain(host(129));
    await memory.flush();
    expect(Object.keys(JSON.parse(await readFile(file, 'utf8')))).toHaveLength(128);
  });

  it('evicts unconfirmed guesses before confirmed strategies, then the oldest', async () => {
    await memory.load();
    const host = (i: number) => `h${i}.example`;
    memory.confirm(host(0), 2);
    memory.observe(`FKB_NEXT ${host(1)} 3`);
    for (let i = 2; i < 128; i++) memory.confirm(host(i), 2);
    memory.confirm('new.example', 4);
    expect(memory.current(host(1))).toBeUndefined();
    expect(memory.current(host(0))).toBe(2);
    expect(memory.current('new.example')).toBe(4);
    // Everything confirmed now: the oldest goes.
    memory.confirm('newer.example', 4);
    expect(memory.current(host(0))).toBeUndefined();
    expect(memory.current(host(2))).toBe(2);
  });
});
