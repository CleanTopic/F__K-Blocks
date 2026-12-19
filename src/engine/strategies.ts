import path from 'node:path';
import { DISCORD_VOICE_PORTS, HTTP_PORT, QUIC_PORTS, TCP_PORTS, UDP_PORTS } from '../shared/config';
import { resolveStoredStrategy } from './blockcheck/composite';
import { BLOB_GOOGLE_QUIC, BLOB_STUN } from './blob-names';
import { blobArgs } from './blobs';
import { FLOWSEAL_VARIANTS } from './flowseal';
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
  youtubeTls?: string[];
  quicRepeats: number;
  discordVoice: string[];
  quic?: string[];
};

const legacyVariants: ProfileVariant[] = [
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

/** Flowseal's variants first: they are known to work on real Russian networks; the three original ones go last. */
const variants: ProfileVariant[] = [
  ...FLOWSEAL_VARIANTS.map((variant) => ({
    id: variant.id,
    name: variant.name,
    tls: variant.tls,
    youtubeTls: variant.youtubeTls,
    quicRepeats: variant.quicRepeats,
    quic: variant.quic ?? [`--lua-desync=fake:blob=${BLOB_GOOGLE_QUIC}:repeats=${variant.quicRepeats}`],
    discordVoice: [`--lua-desync=fake:blob=${variant.voice ?? BLOB_STUN}:repeats=6`],
  })),
  ...legacyVariants,
];

function checkInputs(root: string, hostlists: HostlistFiles): void {
  if (!path.isAbsolute(root)) {
    throw new TypeError('zapret2 root must be an absolute path');
  }
  for (const file of [hostlists.tls, hostlists.youtube, hostlists.quic, hostlists.exclude]) {
    if (file !== null && !path.isAbsolute(file)) throw new TypeError('hostlist files must be absolute paths');
  }
}

/** Desync chains that replace the defaults of a profile set; the HTTP profile exists only when `http` is given. */
interface ProfileChains {
  tls: string[];
  youtubeTls?: string[];
  quicRepeats: number;
  discordVoice: string[];
  /** Replaces the QUIC `fake` chain of the variant. */
  quic?: string[];
  /** Adds a profile for plain HTTP (TCP port 80) and extends the WinDivert filter by that port. */
  http?: string[];
}

/** The profiles (TLS, optional HTTP, QUIC, Discord voice) around one TLS desync chain. */
function buildArgs(root: string, luaArgs: string[], hostlists: HostlistFiles, chains: ProfileChains): string[] {
  const exclude = hostlists.exclude ? [`--hostlist-exclude=${hostlists.exclude}`] : [];
  const resolvedRoot = path.resolve(root);
  const tcpPorts = chains.http ? `${TCP_PORTS},${HTTP_PORT}` : TCP_PORTS;
  return [
    `--chdir=${resolvedRoot}`,
    `--wf-tcp-out=${tcpPorts}`,
    `--wf-udp-out=${UDP_PORTS}`,
    ...blobArgs(resolvedRoot),
    ...luaArgs,
    ...(chains.youtubeTls
      ? [
          '--new',
          '--name=youtube-tls',
          '--filter-tcp=443',
          '--hostlist=' + hostlists.youtube,
          ...exclude,
          '--payload=tls_client_hello',
          ...chains.youtubeTls,
        ]
      : []),
    '--new',
    '--name=services-tls',
    `--filter-tcp=${TCP_PORTS}`,
    `--hostlist=${hostlists.tls}`,
    ...exclude,
    '--payload=tls_client_hello',
    ...chains.tls,
    ...(chains.http
      ? [
          '--new',
          '--name=services-http',
          `--filter-tcp=${HTTP_PORT}`,
          `--hostlist=${hostlists.tls}`,
          ...exclude,
          '--payload=http_req',
          ...chains.http,
        ]
      : []),
    '--new',
    '--name=services-quic',
    `--filter-udp=${QUIC_PORTS}`,
    `--hostlist=${hostlists.quic}`,
    ...exclude,
    '--payload=quic_initial',
    ...(chains.quic ?? [`--lua-desync=fake:blob=fake_default_quic:repeats=${chains.quicRepeats}`]),
    '--new',
    '--name=discord-voice',
    `--filter-udp=${DISCORD_VOICE_PORTS}`,
    '--filter-l7=discord,stun',
    '--payload=discord_ip_discovery,stun',
    ...chains.discordVoice,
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
 * Profile of an automatically found strategy: the Discord voice profile of the first built-in variant, the TLS
 * chain `generated.args`, and optionally an HTTP profile (`httpArgs`) and a replacement of the QUIC chain
 * (`quicArgs`). Throws unless every chain is exactly a candidate of the blockcheck generator for its protocol
 * (src/engine/blockcheck): the chains may come from the preferences file, which is not trusted.
 */
export function buildGeneratedStrategy(
  root: string,
  luaArgs: string[],
  hostlists: HostlistFiles,
  generated: {
    id: string;
    name: string;
    args: readonly string[];
    httpArgs?: readonly string[] | null;
    quicArgs?: readonly string[] | null;
  },
): Strategy {
  checkInputs(root, hostlists);
  const resolved = resolveStoredStrategy(generated);
  if (!resolved) throw new TypeError('desync arguments are not in the allowlist');
  const base = legacyVariants[0];
  return {
    id: generated.id,
    name: generated.name,
    args: buildArgs(root, luaArgs, hostlists, {
      ...base,
      tls: [...resolved.tls.args],
      ...(resolved.http ? { http: [...resolved.http.args] } : {}),
      ...(resolved.quic ? { quic: [...resolved.quic.args] } : {}),
    }),
  };
}
