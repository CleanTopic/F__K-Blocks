import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HostlistFiles } from './hostlists';
import { buildStrategies } from './strategies';

const root = path.resolve('resources', 'zapret2');
const hostlists: HostlistFiles = {
  tls: path.resolve('userData', 'hostlists', 'include-tls.txt'),
  quic: path.resolve('userData', 'hostlists', 'include-quic.txt'),
  exclude: path.resolve('userData', 'hostlists', 'exclude.txt'),
};
const luaArgs = [
  `--lua-init=@${path.join(root, 'lua', 'zapret-lib.lua')}`,
  `--lua-init=@${path.join(root, 'lua', 'zapret-antidpi.lua')}`,
];

describe('buildStrategies', () => {
  it('returns three fixed full profiles with unique identifiers', () => {
    const strategies = buildStrategies(root, luaArgs, hostlists);

    expect(strategies).toHaveLength(3);
    expect(new Set(strategies.map(({ id }) => id)).size).toBe(strategies.length);
    for (const strategy of strategies) {
      expect(strategy.name.length).toBeGreaterThan(0);
      expect(strategy.args).toContain('--new');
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
      expect(strategy.args.filter((arg) => arg === `--hostlist-exclude=${hostlists.exclude}`)).toHaveLength(2);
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

  it('omits --hostlist-exclude when there are no exclusions', () => {
    for (const strategy of buildStrategies(root, luaArgs, { ...hostlists, exclude: null })) {
      expect(strategy.args.some((arg) => arg.startsWith('--hostlist-exclude'))).toBe(false);
    }
  });

  it('rejects relative hostlist paths', () => {
    expect(() => buildStrategies(root, luaArgs, { ...hostlists, tls: 'include.txt' })).toThrow(TypeError);
  });

  it('does not add external scripts or custom blobs', () => {
    for (const strategy of buildStrategies(root, luaArgs, hostlists)) {
      const desyncArgs = strategy.args.filter((arg) => arg.startsWith('--lua-desync='));
      for (const arg of desyncArgs) {
        expect(arg).not.toContain('@/');
        expect(arg).not.toContain('@\\');
      }
      expect(strategy.args.some((arg) => arg.startsWith('--blob='))).toBe(false);
    }
  });

  it('requires an absolute zapret2 resource root', () => {
    expect(() => buildStrategies('relative/zapret2', luaArgs, hostlists)).toThrow(TypeError);
  });
});
