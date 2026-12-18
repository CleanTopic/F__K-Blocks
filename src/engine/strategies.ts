import path from "node:path";
import { DISCORD_VOICE_PORTS, QUIC_PORTS, TCP_PORTS, UDP_PORTS } from "../shared/config";
import type { HostlistFiles } from "./hostlists";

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
    id: "balanced-fake",
    name: "Базовый fake",
    tls: ["--lua-desync=fake:blob=fake_default_tls:repeats=4"],
    quicRepeats: 4,
    discordVoice: ["--lua-desync=fake:blob=fake_default_quic:repeats=4"],
  },
  {
    id: "tls-split",
    name: "TLS fake + multisplit",
    tls: [
      "--lua-desync=fake:blob=fake_default_tls:repeats=2",
      "--lua-desync=multisplit:pos=midsld",
    ],
    quicRepeats: 5,
    discordVoice: [
      "--lua-desync=fake:blob=fake_default_quic:repeats=4",
      "--lua-desync=udplen:increment=32:min=1200:max=1300",
    ],
  },
  {
    id: "tls-hostfake",
    name: "TLS hostfakesplit",
    tls: ["--lua-desync=hostfakesplit:host=www.microsoft.com:midhost=midsld"],
    quicRepeats: 5,
    discordVoice: [
      "--lua-desync=fake:blob=fake_default_quic:repeats=4",
      "--lua-desync=udplen:increment=32:min=1200:max=1300",
    ],
  },
];

/**
 * Creates fixed Windows profiles for the built-in and user services.
 * The supplied Lua arguments come from the bundled-installation engine. Domains never appear
 * in the arguments: they live in generated hostlist files, referenced by absolute path only.
 */
export function buildStrategies(root: string, luaArgs: string[], hostlists: HostlistFiles): Strategy[] {
  if (!path.isAbsolute(root)) {
    throw new TypeError("zapret2 root must be an absolute path");
  }
  for (const file of [hostlists.tls, hostlists.quic, hostlists.exclude]) {
    if (file !== null && !path.isAbsolute(file)) throw new TypeError("hostlist files must be absolute paths");
  }
  const exclude = hostlists.exclude ? [`--hostlist-exclude=${hostlists.exclude}`] : [];

  const resolvedRoot = path.resolve(root);
  const commonArgs = [
    `--chdir=${resolvedRoot}`,
    `--wf-tcp-out=${TCP_PORTS}`,
    `--wf-udp-out=${UDP_PORTS}`,
    ...luaArgs,
  ];

  return variants.map((variant) => ({
    id: variant.id,
    name: variant.name,
    args: [
      ...commonArgs,
      "--new",
      "--name=services-tls",
      `--filter-tcp=${TCP_PORTS}`,
      "--filter-l7=tls",
      `--hostlist=${hostlists.tls}`,
      ...exclude,
      "--payload=tls_client_hello",
      ...variant.tls,
      "--new",
      "--name=services-quic",
      `--filter-udp=${QUIC_PORTS}`,
      "--filter-l7=quic",
      `--hostlist=${hostlists.quic}`,
      ...exclude,
      "--payload=quic_initial",
      `--lua-desync=fake:blob=fake_default_quic:repeats=${variant.quicRepeats}`,
      "--new",
      "--name=discord-voice",
      `--filter-udp=${DISCORD_VOICE_PORTS}`,
      "--filter-l7=discord,stun",
      "--payload=discord_ip_discovery,stun",
      ...variant.discordVoice,
    ],
  }));
}
