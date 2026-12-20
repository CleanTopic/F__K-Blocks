import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DISCORD_VOICE_PORTS, UDP_PORTS } from '../shared/config';
import { FLOWSEAL_VARIANTS } from './flowseal';
import { buildDomainAuto, buildPreset2 } from './preset2';
import { buildAppAuto } from './app-profile';

const root = path.resolve('тест запущен');
const lists = {
  tls: path.join(root, 'tls'),
  youtube: path.join(root, 'youtube'),
  quic: path.join(root, 'quic'),
  exclude: path.join(root, 'exclude'),
};
const lua = ['--lua-init=@lib.lua', '--lua-init=@antidpi.lua'];
const seed = ['--lua-init=@zapret-auto.lua', '--lua-init=@fkb-auto.lua'];
const preset = buildPreset2(root, lua, lists);
const auto = buildDomainAuto(root, lua, lists, seed);

it('preserves all service filters and ports when guarding app exclusions', () => {
  const { args } = buildAppAuto(root, lua, lists, [], true);
  const selectors = (items: string[]) => items.filter((arg) => /^--(wf-|filter-|hostlist)/.test(arg));
  expect(selectors(args)).toEqual(selectors(auto.args));
  expect(args.filter((arg) => arg === '--lua-desync=fkb_app')).toHaveLength(6);
});

it('gates every app profile before any action, covers nonstandard ports and keeps domain exclusions', () => {
  const { args } = buildAppAuto(root, lua, lists, []);
  expect(args).toContain('--wf-tcp-out=1-65535');
  expect(args).toContain('--wf-udp-out=1-65535');
  expect(args).not.toContain('--hostlist=' + lists.tls);
  expect(args).not.toContain('--hostlist=' + lists.quic);
  expect(args.filter((arg) => arg === '--hostlist-exclude=' + lists.exclude)).toHaveLength(5);
  const profiles = args.join('\n').split('\n--new\n');
  expect(profiles).toHaveLength(6);
  for (const profile of profiles) {
    const actions = profile.split('\n').filter((arg) => arg.startsWith('--lua-desync='));
    expect(actions[0]).toBe('--lua-desync=fkb_app');
    expect(actions.length).toBeGreaterThan(1);
    if (profile.includes('-tls\n')) expect(actions[1]).toContain('fkb_circular');
  }
});
function profile(args: string[], name: string) {
  const first = args.indexOf('--name=' + name);
  expect(first).toBeGreaterThan(0);
  const end = args.indexOf('--new', first);
  return args.slice(first + 1, end < 0 ? undefined : end);
}

describe('preset2 and domain-auto', () => {
  it.each([preset, auto])('scopes $id to the application lists and voice traffic', ({ args }) => {
    expect(args.filter((arg) => arg === '--new')).toHaveLength(5);
    expect(args.indexOf('--filter-tcp=80')).toBeLessThan(args.indexOf('--new'));
    expect(args).toContain('--wf-tcp-out=80,443');
    expect(args).toContain('--wf-udp-out=' + UDP_PORTS);
    expect(args.join(' ')).not.toMatch(/wireguard|wf-raw/i);
    for (const [name, file] of Object.entries({
      'services-http': lists.tls,
      'services-tls': lists.tls,
      'youtube-tls': lists.youtube,
      'youtube-quic': lists.youtube,
      'services-quic': lists.quic,
    })) {
      expect(profile(args, name)).toEqual(
        expect.arrayContaining(['--hostlist=' + file, '--hostlist-exclude=' + lists.exclude]),
      );
    }
    expect(profile(args, 'discord-voice')).toEqual(
      expect.arrayContaining([
        '--filter-udp=' + DISCORD_VOICE_PORTS,
        '--filter-l7=discord,stun',
        '--payload=discord_ip_discovery,stun',
      ]),
    );
  });
  it('keeps canonical HTTP and UDP profiles identical and loads trusted Lua in order', () => {
    expect(preset.id).toBe('preset2');
    expect(auto.id).toBe('domain-auto');
    expect(auto.args.slice(auto.args.indexOf(lua[0]), auto.args.indexOf(lua[0]) + 4)).toEqual([...lua, ...seed]);
    expect(preset.args.join(' ')).not.toMatch(/wf-tcp-in|circular|strategy=/);
    expect(auto.args).toContain('--wf-tcp-in=443');
    for (const name of ['services-http', 'youtube-quic', 'services-quic', 'discord-voice']) {
      expect(profile(auto.args, name)).toEqual(profile(preset.args, name));
    }
    expect(profile(preset.args, 'youtube-quic')).toContain('--lua-desync=fake:blob=quic_google:repeats=11');
    expect(profile(preset.args, 'services-http')).toContain('--payload=http_req');
  });
  it.each(['youtube-tls', 'services-tls'])(
    'limits actions to outgoing ClientHello and preserves six distinct chains for %s',
    (name) => {
      const args = profile(auto.args, name);
      const start = args.indexOf('--payload=all');
      expect(args.slice(start - 2, start + 5)).toEqual([
        '--in-range=-s5556',
        '--out-range=-s34228',
        '--payload=all',
        `--lua-desync=fkb_circular:fails=1:key=${name === 'youtube-tls' ? 'fkb_youtube' : 'fkb_services'}`,
        '--in-range=x',
        '--out-range=-d10',
        '--payload=tls_client_hello',
      ]);
      const calls = args.slice(start + 5);
      const chains = Array.from({ length: 6 }, (_, i) =>
        calls.filter((a) => a.endsWith(':strategy=' + (i + 1))).map((a) => a.split(':strategy=')[0]),
      );
      expect(chains.flat()).toHaveLength(calls.length);
      expect(new Set(chains.map((chain) => chain.join(' '))).size).toBe(6);
      for (const [i, id] of [
        [0, 'flowseal-alt8'],
        [1, 'flowseal-alt11'],
        [3, 'flowseal-general'],
        [4, 'flowseal-general-ipid'],
      ] as const) {
        const flow = FLOWSEAL_VARIANTS.find((v) => v.id === id)!;
        expect(chains[i]).toEqual(name === 'youtube-tls' ? (flow.youtubeTls ?? flow.tls) : flow.tls);
      }
      expect(chains[2]).toEqual(profile(preset.args, name).filter((a) => a.startsWith('--lua-desync=')));
      expect(chains[5]).toEqual(['--lua-desync=fake:blob=fake_default_tls:repeats=4']);
    },
  );
  it('rejects relative paths and omits missing exclusions', () => {
    expect(() => buildPreset2('.', lua, lists)).toThrow(TypeError);
    expect(() => buildDomainAuto(root, lua, { ...lists, youtube: 'relative' }, seed)).toThrow(TypeError);
    expect(buildPreset2(root, lua, { ...lists, exclude: null }).args.join(' ')).not.toContain('--hostlist-exclude');
  });
});
