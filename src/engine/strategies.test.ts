import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HostlistFiles } from './hostlists';
import { allCandidateList, composeStrategy, matchesArgumentGrammar } from './blockcheck';
import { blobArgs, FAKE_BLOB_FILES } from './blobs';
import { FLOWSEAL_VARIANTS } from './flowseal';
import { buildGeneratedStrategy, buildStrategies } from './strategies';

const root = path.resolve('resources', 'zapret2');
const hostlists: HostlistFiles = {
  youtube: path.resolve('userData', 'hostlists', 'include-youtube.txt'),
  tls: path.resolve('userData', 'hostlists', 'include-tls.txt'),
  quic: path.resolve('userData', 'hostlists', 'include-quic.txt'),
  exclude: path.resolve('userData', 'hostlists', 'exclude.txt'),
};
const luaArgs = [
  `--lua-init=@${path.join(root, 'lua', 'zapret-lib.lua')}`,
  `--lua-init=@${path.join(root, 'lua', 'zapret-antidpi.lua')}`,
];

describe('buildStrategies', () => {
  it('returns fixed full profiles with unique identifiers: Flowseal ports first, the three original ones last', () => {
    const strategies = buildStrategies(root, luaArgs, hostlists);

    expect(strategies).toHaveLength(FLOWSEAL_VARIANTS.length + 3);
    expect(strategies.slice(0, FLOWSEAL_VARIANTS.length).map(({ id }) => id)).toEqual(
      FLOWSEAL_VARIANTS.map(({ id }) => id),
    );
    expect(strategies.slice(-3).map(({ id }) => id)).toEqual(['balanced-fake', 'tls-split', 'tls-hostfake']);
    expect(new Set(strategies.map(({ id }) => id)).size).toBe(strategies.length);
    for (const strategy of strategies) {
      expect(strategy.name.length).toBeGreaterThan(0);
      expect(strategy.args).toContain('--new');
      expect(strategy.args.slice(0, strategy.args.indexOf('--new')).some((a) => a.startsWith('--filter-tcp='))).toBe(
        true,
      );
      expect(strategy.args).toContain(luaArgs[0]);
      expect(strategy.args).toContain(luaArgs[1]);
      expect(strategy.args.indexOf(luaArgs[0])).toBeLessThan(strategy.args.indexOf(luaArgs[1]));
    }
  });

  it('keeps paths with spaces and Cyrillic as single absolute argv entries', () => {
    const localizedRoot = path.resolve('resources', 'F__K Blocks Тест', 'zapret2');
    const localizedLua = [
      `--lua-init=@${path.join(localizedRoot, 'lua', 'zapret-lib.lua')}`,
      `--lua-init=@${path.join(localizedRoot, 'lua', 'zapret-antidpi.lua')}`,
    ];

    for (const strategy of buildStrategies(localizedRoot, localizedLua, hostlists)) {
      expect(strategy.args[0]).toBe(`--chdir=${localizedRoot}`);
      expect(strategy.args[0]).not.toContain('"');
      expect(strategy.args).toContain(localizedLua[0]);
      expect(strategy.args).toContain(localizedLua[1]);
    }
  });

  it('limits every domain profile to generated hostlist files and excludes', () => {
    for (const strategy of buildStrategies(root, luaArgs, hostlists)) {
      const tls = strategy.args.indexOf('--name=services-tls');
      const quic = strategy.args.indexOf('--name=services-quic');
      expect(strategy.args).toContain(`--hostlist=${hostlists.tls}`);
      expect(strategy.args).toContain(`--hostlist=${hostlists.quic}`);
      expect(strategy.args.filter((arg) => arg === `--hostlist-exclude=${hostlists.exclude}`)).toHaveLength(
        strategy.args.includes('--name=youtube-tls') ? 3 : 2,
      );
      // Each profile gets its own list, and the exclude list sits inside the same profile.
      expect(strategy.args.indexOf(`--hostlist=${hostlists.tls}`)).toBeGreaterThan(tls);
      expect(strategy.args.indexOf(`--hostlist=${hostlists.quic}`)).toBeGreaterThan(quic);
      expect(strategy.args.some((arg) => arg.startsWith('--hostlist-domains='))).toBe(false);
      expect(strategy.args.some((arg) => arg.startsWith('--hostlist-exclude-domains='))).toBe(false);
      expect(strategy.args).not.toContain('--ipset');
      expect(strategy.args).not.toContain('--hostlist-auto');
      expect(strategy.args).not.toContain('--wf-udp-out=*');
      expect(strategy.args).not.toContain('--wf-tcp-out=*');
    }
  });

  it('tries ALT8 first with a separate YouTube profile before the common rules', () => {
    const [first] = buildStrategies(root, luaArgs, hostlists);
    expect(first.id).toBe('flowseal-alt8');
    const split = first.args.indexOf('--name=services-tls');
    const video = first.args.slice(0, split);
    expect(video).toContain('--hostlist=' + hostlists.youtube);
    expect(video).toContain('--hostlist-exclude=' + hostlists.exclude);
    expect(video).toContain(
      '--lua-desync=fake:blob=fake_default_tls:tcp_seq=2:tcp_ack=-66000:tcp_ts_up:ip_id=zero:repeats=6',
    );
    expect(first.args.slice(split)).toContain(
      '--lua-desync=fake:blob=fake_default_tls:tcp_seq=2:tcp_ack=-66000:tcp_ts_up:repeats=6',
    );
  });

  it('uses the pinned ALT11 payloads and keeps YouTube overrides inside its profile', () => {
    const [, alt] = buildStrategies(root, luaArgs, hostlists);
    expect(alt.id).toBe('flowseal-alt11');
    const split = alt.args.indexOf('--name=services-tls');
    expect(alt.args.slice(0, split).join(' ')).toContain('seqovl=600:seqovl_pattern=fs_google:ip_id=zero');
    expect(alt.args.slice(split).join(' ')).toContain('seqovl=661:seqovl_pattern=fs_sferum');
    expect(alt.args.slice(split).join(' ')).not.toContain('ip_id=zero');
  });

  it('omits --hostlist-exclude when there are no exclusions', () => {
    for (const strategy of buildStrategies(root, luaArgs, { ...hostlists, exclude: null })) {
      expect(strategy.args.some((arg) => arg.startsWith('--hostlist-exclude'))).toBe(false);
    }
  });

  it('rejects relative hostlist paths', () => {
    expect(() => buildStrategies(root, luaArgs, { ...hostlists, tls: 'include.txt' })).toThrow(TypeError);
  });

  it('does not add external scripts; the only blobs are the pinned files of the bundled fake folder', () => {
    for (const strategy of buildStrategies(root, luaArgs, hostlists)) {
      const desyncArgs = strategy.args.filter((arg) => arg.startsWith('--lua-desync='));
      for (const arg of desyncArgs) {
        expect(arg).not.toContain('@/');
        expect(arg).not.toContain('@\\');
      }
      expect(strategy.args.filter((arg) => arg.startsWith('--blob='))).toEqual(blobArgs(root));
    }
  });

  it('requires an absolute zapret2 resource root', () => {
    expect(() => buildStrategies('relative/zapret2', luaArgs, hostlists)).toThrow(TypeError);
  });
});

describe('Flowseal ports', () => {
  it('pass the argument grammar of the allowlist and fit its length limit', () => {
    for (const variant of FLOWSEAL_VARIANTS) {
      if (variant.youtubeTls) expect(matchesArgumentGrammar(variant.youtubeTls)).toBe(true);
      expect(matchesArgumentGrammar(variant.tls), variant.id).toBe(true);
    }
  });

  it('reference only declared blobs and no Flowseal-only blob names', () => {
    const declared = new Set(['0x00000000', 'fake_default_tls', 'fake_default_quic', ...Object.keys(FAKE_BLOB_FILES)]);
    for (const strategy of buildStrategies(root, luaArgs, hostlists)) {
      const text = strategy.args.filter((arg) => arg.startsWith('--lua-desync=')).join(' ');
      expect(text).not.toMatch(/tls_4pda|tls_sferum|ACTIVE_|stun2/);
      for (const arg of strategy.args.filter((item) => item.startsWith('--lua-desync=')))
        for (const match of arg.matchAll(/(?:blob|seqovl_pattern)=([^:]+)/g)) expect(declared.has(match[1])).toBe(true);
    }
  });

  it('keep the QUIC chain per variant and the Discord voice profile on discord,stun', () => {
    for (const variant of FLOWSEAL_VARIANTS) {
      const strategy = buildStrategies(root, luaArgs, hostlists).find(({ id }) => id === variant.id)!;
      if (variant.quic) expect(strategy.args).toEqual(expect.arrayContaining(variant.quic));
      else expect(strategy.args).toContain(`--lua-desync=fake:blob=quic_google:repeats=${variant.quicRepeats}`);
      expect(strategy.args).toContain('--lua-desync=fake:blob=' + (variant.voice ?? 'stun') + ':repeats=6');
      expect(strategy.args).toContain('--filter-l7=discord,stun');
      // Like Flowseal, the TLS, HTTP and QUIC profiles are selected by port and hostlist, not by --filter-l7.
      expect(strategy.args.filter((arg) => arg.startsWith('--filter-l7='))).toEqual(['--filter-l7=discord,stun']);
    }
  });
});

describe('buildGeneratedStrategy', () => {
  const candidate = allCandidateList().find((c) => c.family === 'split')!;
  const generated = { id: candidate.id, name: candidate.name, args: candidate.args };

  it('replaces only the TLS desync chain of the first built-in profile', () => {
    const balanced = buildStrategies(root, luaArgs, hostlists).find(({ id }) => id === 'balanced-fake')!;
    const strategy = buildGeneratedStrategy(root, luaArgs, hostlists, generated);
    expect(strategy).toMatchObject({ id: candidate.id, name: candidate.name });
    const tlsStart = strategy.args.indexOf('--payload=tls_client_hello') + 1;
    const tlsEnd = strategy.args.indexOf('--new', tlsStart);
    expect(strategy.args.slice(tlsStart, tlsEnd)).toEqual(candidate.args);
    // Everything else, including QUIC, Discord voice, hostlists and ports, is the built-in profile.
    const strip = (args: string[]) => {
      const start = args.indexOf('--payload=tls_client_hello') + 1;
      return [...args.slice(0, start), ...args.slice(args.indexOf('--new', start))];
    };
    expect(strip(strategy.args)).toEqual(strip(balanced.args));
  });

  it('refuses arguments that are not an allowlisted candidate', () => {
    for (const args of [['--lua-desync=exec:cmd=calc'], [...candidate.args, '--debug'], []]) {
      expect(() => buildGeneratedStrategy(root, luaArgs, hostlists, { ...generated, args })).toThrow(TypeError);
    }
  });

  it('keeps the checks of the built-in builder', () => {
    expect(() => buildGeneratedStrategy('relative', luaArgs, hostlists, generated)).toThrow(TypeError);
  });
});

describe('buildGeneratedStrategy with HTTP and QUIC chains', () => {
  const tls = allCandidateList('tls').find((c) => c.family === 'split')!;
  const http = allCandidateList('http').find((c) => c.family === 'split')!;
  const quic = allCandidateList('quic')[2];
  const base = { id: 'auto-test', name: 'test', args: tls.args };
  const section = (args: string[], name: string) => {
    const start = args.indexOf(`--name=${name}`);
    return start < 0
      ? null
      : args.slice(start, args.indexOf('--new', start) < 0 ? undefined : args.indexOf('--new', start));
  };

  it('adds an HTTP profile on port 80 and extends the TCP filter only when an HTTP chain is given', () => {
    const plain = buildGeneratedStrategy(root, luaArgs, hostlists, base);
    expect(plain.args.some((arg) => arg.includes('services-http'))).toBe(false);
    expect(plain.args).toContain('--wf-tcp-out=443,2053,2083,2087,2096,8443');

    const withHttp = buildGeneratedStrategy(root, luaArgs, hostlists, { ...base, httpArgs: http.args });
    expect(withHttp.args).toContain('--wf-tcp-out=443,2053,2083,2087,2096,8443,80');
    expect(section(withHttp.args, 'services-http')).toEqual([
      '--name=services-http',
      '--filter-tcp=80',
      `--hostlist=${hostlists.tls}`,
      `--hostlist-exclude=${hostlists.exclude}`,
      '--payload=http_req',
      ...http.args,
    ]);
    // The TLS profile is untouched and still comes first.
    expect(section(withHttp.args, 'services-tls')).toEqual(section(plain.args, 'services-tls'));
    expect(withHttp.args.indexOf('--name=services-tls')).toBeLessThan(withHttp.args.indexOf('--name=services-http'));
  });

  it('replaces only the QUIC chain when a QUIC chain is given', () => {
    const plain = buildGeneratedStrategy(root, luaArgs, hostlists, base);
    const withQuic = buildGeneratedStrategy(root, luaArgs, hostlists, { ...base, quicArgs: quic.args });
    expect(section(withQuic.args, 'services-quic')).toEqual([
      ...section(plain.args, 'services-quic')!.slice(0, -1),
      ...quic.args,
    ]);
    expect(section(withQuic.args, 'discord-voice')).toEqual(section(plain.args, 'discord-voice'));
    expect(withQuic.args).toContain('--wf-tcp-out=443,2053,2083,2087,2096,8443');
  });

  it('builds the composed strategy of the generator', () => {
    const composed = composeStrategy({ tls, http, quic });
    const built = buildGeneratedStrategy(root, luaArgs, hostlists, {
      id: composed.id,
      name: composed.name,
      args: composed.tls.args,
      httpArgs: composed.http!.args,
      quicArgs: composed.quic!.args,
    });
    expect(built.id).toBe(composed.id);
    expect(section(built.args, 'services-http')).not.toBeNull();
  });

  it('refuses a chain that is not a candidate of its own protocol', () => {
    const tlsOnly = allCandidateList('tls').find((c) => c.family === 'seqovl' && c.args[0].includes('sniext'))!;
    for (const extra of [
      { httpArgs: tlsOnly.args },
      { httpArgs: ['--lua-desync=exec:cmd=calc'] },
      { httpArgs: [...http.args, '--debug'] },
      { httpArgs: [] },
      { quicArgs: http.args },
      { quicArgs: ['--filter-udp=1-65535'] },
    ]) {
      expect(() => buildGeneratedStrategy(root, luaArgs, hostlists, { ...base, ...extra })).toThrow(TypeError);
    }
    // An HTTP chain in the TLS slot is refused too.
    expect(() => buildGeneratedStrategy(root, luaArgs, hostlists, { ...base, args: [...http.args, '--x'] })).toThrow(
      TypeError,
    );
  });
});
