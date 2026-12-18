import path from 'node:path';
import { DISCORD_VOICE_PORTS, QUIC_PORTS, TCP_PORTS, UDP_PORTS } from '../shared/config';
import { isAllowedDesyncArgs } from './blockcheck/allowlist';
import type { HostlistFiles } from './hostlists';

export interface Strategy {
  id: string;
  name: string;
  args: string[];
}

type ProfileVariant = {
  id: string;
  name: string;
  tls: string[];
  quicRepeats: number;
  discordVoice: string[];
};

const variants: ProfileVariant[] = [
  {
    id: 'balanced-fake',
    name: 'Базовый fake',
    tls: ['--lua-desync=fake:blob=fake_default_tls:repeats=4'],
    quicRepeats: 4,
    discordVoice: ['--lua-desync=fake:blob=fake_default_quic:repeats=4'],
  },
  {
    id: 'tls-split',
    name: 'TLS fake + multisplit',
    tls: ['--lua-desync=fake:blob=fake_default_tls:repeats=2', '--lua-desync=multisplit:pos=midsld'],
    quicRepeats: 5,
    discordVoice: [
      '--lua-desync=fake:blob=fake_default_quic:repeats=4',
      '--lua-desync=udplen:increment=32:min=1200:max=1300',
    ],
  },
  {
    id: 'tls-hostfake',
    name: 'TLS hostfakesplit',
    tls: ['--lua-desync=hostfakesplit:host=www.microsoft.com:midhost=midsld'],
    quicRepeats: 5,
    discordVoice: [
      '--lua-desync=fake:blob=fake_default_quic:repeats=4',
      '--lua-desync=udplen:increment=32:min=1200:max=1300',
    ],
  },
];

function checkInputs(root: string, hostlists: HostlistFiles): void {
  if (!path.isAbsolute(root)) {
    throw new TypeError('zapret2 root must be an absolute path');
  }
  for (const file of [hostlists.tls, hostlists.quic, hostlists.exclude]) {
    if (file !== null && !path.isAbsolute(file)) throw new TypeError('hostlist files must be absolute paths');
  }
}

/** The three profiles (TLS, QUIC, Discord voice) around one TLS desync chain. */
function buildArgs(
  root: string,
  luaArgs: string[],
  hostlists: HostlistFiles,
  variant: Pick<ProfileVariant, 'tls' | 'quicRepeats' | 'discordVoice'>,
): string[] {
  const exclude = hostlists.exclude ? [`--hostlist-exclude=${hostlists.exclude}`] : [];
  const resolvedRoot = path.resolve(root);
  return [
    `--chdir=${resolvedRoot}`,
    `--wf-tcp-out=${TCP_PORTS}`,
    `--wf-udp-out=${UDP_PORTS}`,
    ...luaArgs,
    '--new',
    '--name=services-tls',
    `--filter-tcp=${TCP_PORTS}`,
    '--filter-l7=tls',
    `--hostlist=${hostlists.tls}`,
    ...exclude,
    '--payload=tls_client_hello',
    ...variant.tls,
    '--new',
    '--name=services-quic',
    `--filter-udp=${QUIC_PORTS}`,
    '--filter-l7=quic',
    `--hostlist=${hostlists.quic}`,
    ...exclude,
    '--payload=quic_initial',
    `--lua-desync=fake:blob=fake_default_quic:repeats=${variant.quicRepeats}`,
    '--new',
    '--name=discord-voice',
    `--filter-udp=${DISCORD_VOICE_PORTS}`,
    '--filter-l7=discord,stun',
    '--payload=discord_ip_discovery,stun',
    ...variant.discordVoice,
  ];
}

/**
 * Creates fixed Windows profiles for the built-in and user services.
 * The supplied Lua arguments come from the bundled-installation engine. Domains never appear
 * in the arguments: they live in generated hostlist files, referenced by absolute path only.
 */
export function buildStrategies(root: string, luaArgs: string[], hostlists: HostlistFiles): Strategy[] {
  checkInputs(root, hostlists);
  return variants.map((variant) => ({
    id: variant.id,
    name: variant.name,
    args: buildArgs(root, luaArgs, hostlists, variant),
  }));
}

/**
 * Profile of an automatically found strategy: the QUIC and Discord voice profiles of the first built-in
 * variant, and the TLS desync chain `desync`. Throws unless `desync` is exactly a candidate of the blockcheck
 * generator (src/engine/blockcheck): the chain may come from the preferences file, which is not trusted.
 */
export function buildGeneratedStrategy(
  root: string,
  luaArgs: string[],
  hostlists: HostlistFiles,
  generated: { id: string; name: string; args: readonly string[] },
): Strategy {
  checkInputs(root, hostlists);
  if (!isAllowedDesyncArgs(generated.args)) throw new TypeError('desync arguments are not in the allowlist');
  const base = variants[0];
  return {
    id: generated.id,
    name: generated.name,
    args: buildArgs(root, luaArgs, hostlists, { ...base, tls: [...generated.args] }),
  };
}
