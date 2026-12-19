import path from 'node:path';
import { DISCORD_VOICE_PORTS, HTTP_PORT, QUIC_PORTS, UDP_PORTS } from '../shared/config';
import { BLOB_GOOGLE_QUIC } from './blob-names';
import { blobArgs } from './blobs';
import { FLOWSEAL_VARIANTS } from './flowseal';
import type { HostlistFiles } from './hostlists';
import type { Strategy } from './strategies';

// Adapted from bol-van/zapret-win-bundle, zapret-winws/preset2_example.cmd (MIT).
// The upstream global randomisation is private to preset2 here, so the other five chains keep their payload.
const randomize = "--lua-init=preset2_tls = tls_mod(fake_default_tls,'rnd,rndsni')";
const httpFooling = 'ip_autottl=-2,3-20:ip6_autottl=-2,3-20:tcp_md5';
const tls = [
  '--lua-desync=fake:blob=preset2_tls:tcp_md5:tcp_seq=-10000:repeats=6',
  '--lua-desync=multidisorder:pos=midsld',
];
const youtubeTls = [
  '--lua-desync=fake:blob=preset2_tls:tcp_md5:repeats=11:tls_mod=rnd,dupsid,sni=www.google.com',
  '--lua-desync=multidisorder:pos=1,midsld',
];

function tlsActions(youtube: boolean, dynamic: boolean): string[] {
  const preset = youtube ? youtubeTls : tls;
  const actions = ['--in-range=x', '--out-range=-d10', '--payload=tls_client_hello'];
  if (!dynamic) return [...actions, ...preset];

  const flow = (id: string) => {
    const variant = FLOWSEAL_VARIANTS.find((v) => v.id === id);
    if (!variant) throw new Error(`Missing TLS variant: ${id}`);
    return youtube && variant.youtubeTls ? variant.youtubeTls : variant.tls;
  };
  // Persisted strategy numbers are one-based. Keep the same order in both profiles.
  const chains = [
    flow('flowseal-alt8'),
    flow('flowseal-alt11'),
    preset,
    flow('flowseal-general'),
    flow('flowseal-general-ipid'),
    ['--lua-desync=fake:blob=fake_default_tls:repeats=4'],
  ];
  return [
    // The detector needs replies and retransmissions. Only outgoing ClientHello packets reach the actions.
    '--in-range=-s5556',
    '--out-range=-s34228',
    '--payload=all',
    `--lua-desync=fkb_circular:fails=1:key=${youtube ? 'fkb_youtube' : 'fkb_services'}`,
    ...actions,
    ...chains.flatMap((chain, index) => chain.map((arg) => `${arg}:strategy=${index + 1}`)),
  ];
}

function profiles(root: string, luaArgs: string[], lists: HostlistFiles, seedArgs?: string[]): string[] {
  if (!path.isAbsolute(root)) throw new TypeError('zapret2 root must be an absolute path');
  for (const file of [lists.tls, lists.youtube, lists.quic, lists.exclude]) {
    if (file !== null && !path.isAbsolute(file)) throw new TypeError('hostlist files must be absolute paths');
  }
  const dynamic = seedArgs !== undefined;
  const profile = (name: string, filter: string, l7: string, file: string) => [
    `--name=${name}`,
    filter,
    `--filter-l7=${l7}`,
    `--hostlist=${file}`,
    ...(lists.exclude ? [`--hostlist-exclude=${lists.exclude}`] : []),
  ];
  const resolvedRoot = path.resolve(root);
  return [
    `--chdir=${resolvedRoot}`,
    `--wf-tcp-out=${HTTP_PORT},443`,
    ...(dynamic ? ['--wf-tcp-in=443'] : []),
    `--wf-udp-out=${UDP_PORTS}`,
    ...blobArgs(resolvedRoot),
    ...luaArgs,
    ...(seedArgs ?? []),
    randomize,
    ...profile('services-http', `--filter-tcp=${HTTP_PORT}`, 'http', lists.tls),
    '--out-range=-d10',
    '--payload=http_req',
    `--lua-desync=fake:blob=fake_default_http:${httpFooling}`,
    `--lua-desync=fakedsplit:${httpFooling}`,
    '--new',
    ...profile('youtube-tls', '--filter-tcp=443', 'tls', lists.youtube),
    ...tlsActions(true, dynamic),
    '--new',
    ...profile('services-tls', '--filter-tcp=443', 'tls', lists.tls),
    ...tlsActions(false, dynamic),
    '--new',
    ...profile('youtube-quic', `--filter-udp=${QUIC_PORTS}`, 'quic', lists.youtube),
    '--payload=quic_initial',
    `--lua-desync=fake:blob=${BLOB_GOOGLE_QUIC}:repeats=11`,
    '--new',
    ...profile('services-quic', `--filter-udp=${QUIC_PORTS}`, 'quic', lists.quic),
    '--payload=quic_initial',
    '--lua-desync=fake:blob=fake_default_quic:repeats=11',
    // No hostname in Discord IP discovery or STUN. Keep the existing voice port and L7 restrictions.
    '--new',
    '--name=discord-voice',
    `--filter-udp=${DISCORD_VOICE_PORTS}`,
    '--filter-l7=discord,stun',
    '--payload=discord_ip_discovery,stun',
    '--lua-desync=fake:blob=0x00000000000000000000000000000000:repeats=2',
  ];
}

export function buildPreset2(root: string, luaArgs: string[], lists: HostlistFiles): Strategy {
  return { id: 'preset2', name: 'Preset 2', args: profiles(root, luaArgs, lists) };
}

export function buildDomainAuto(root: string, luaArgs: string[], lists: HostlistFiles, seedArgs: string[]): Strategy {
  return { id: 'domain-auto', name: 'Автоподбор по доменам', args: profiles(root, luaArgs, lists, seedArgs) };
}
