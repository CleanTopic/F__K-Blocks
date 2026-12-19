/**
 * Built-in strategies adapted from Flowseal/zapret-discord-youtube (general.bat and the "general (ALT*).bat" files).
 * Source: https://github.com/Flowseal/zapret-discord-youtube — MIT, Copyright (c) 2024-2026 Flowseal;
 * the zapret2 scripts it builds on are MIT, Copyright (c) 2016-2026 bol-van (see THIRD_PARTY_NOTICES.md).
 *
 * Flowseal 2.x runs the same engine as this app (winws2 with Lua desync), so the techniques carry over directly.
 * Fake payloads: Flowseal loads its own `.bin` files; this app uses the same-content files of the official zapret2
 * v1.0.4 release instead (`tls_clienthello_www_google_com.bin` is the 681-byte `tls_google`, see blobs.ts).
 * Flowseal's 4pda/sferum/sochi and its Discord UDP blobs have no counterpart in that release and are not ported
 * (voice uses the release's `stun.bin`). `syndata` is not ported: it needs the experimental `--ipcache-hostname`.
 * The ALT variants are ported at the level of technique (the same fooling parameters, split positions and
 * overlaps), not byte for byte, and have not been run on Windows. The mapping is in docs/auto-strategy.md.
 */

import { BLOB_GOOGLE_TLS } from './blob-names';

export interface FlowsealVariant {
  id: string;
  name: string;
  /** TLS desync chain (Flowseal's Discord/YouTube/domain profiles share one). */
  tls: string[];
  /** Repeats of the QUIC fake (`fake:blob=quic_google:repeats=N` in Flowseal). */
  quicRepeats: number;
}

const FAKE_TLS = BLOB_GOOGLE_TLS;
const overlap = `seqovl=#${FAKE_TLS}:seqovl_pattern=${FAKE_TLS}`;
const fake = (params: string) => `--lua-desync=fake:blob=${FAKE_TLS}:${params}`;
const desync = (chain: string) => `--lua-desync=${chain}`;

export const FLOWSEAL_VARIANTS: readonly FlowsealVariant[] = [
  {
    // general.bat: multisplit at 1 with a 681-byte overlap from a Google ClientHello.
    id: 'flowseal-general',
    name: 'Flowseal: general',
    tls: [desync(`multisplit:pos=1:${overlap}`)],
    quicRepeats: 6,
  },
  {
    // The YouTube profile of general.bat adds ip_id=zero.
    id: 'flowseal-general-ipid',
    name: 'Flowseal: general + ip_id=zero',
    tls: [desync(`multisplit:pos=1:${overlap}:ip_id=zero`)],
    quicRepeats: 6,
  },
  {
    id: 'flowseal-alt-ts',
    name: 'Flowseal: ALT (fake tcp_ts + multisplit)',
    tls: [fake('tcp_ts=-600000:repeats=6'), desync(`multisplit:pos=2:seqovl=652:seqovl_pattern=${FAKE_TLS}`)],
    quicRepeats: 6,
  },
  {
    id: 'flowseal-alt-seq2',
    name: 'Flowseal: ALT (fake tcp_seq=2 + multidisorder)',
    tls: [fake('tcp_seq=2:tcp_ack=-66000:tcp_ts_up:repeats=8'), desync('multidisorder:pos=1,midsld')],
    quicRepeats: 6,
  },
  {
    id: 'flowseal-alt-seq-neg',
    name: 'Flowseal: ALT (fake tcp_seq=-10000 + multisplit)',
    tls: [
      fake('tcp_seq=-10000:tcp_ack=-66000:repeats=8'),
      desync(`multisplit:pos=1,midsld-1,endhost-1:seqovl=717:seqovl_pattern=${FAKE_TLS}`),
    ],
    quicRepeats: 8,
  },
  {
    id: 'flowseal-alt-seq-big',
    name: 'Flowseal: ALT (fake tcp_seq=10000000 + multisplit)',
    tls: [
      fake('tcp_seq=10000000:tcp_ack=-66000:repeats=8'),
      desync(`multisplit:pos=sld,sld+3,endhost-1:seqovl=600:seqovl_pattern=${FAKE_TLS}`),
    ],
    quicRepeats: 8,
  },
  {
    id: 'flowseal-alt-sni',
    name: 'Flowseal: ALT (fake with SNI www.google.com)',
    tls: [
      `--lua-desync=fake:blob=${FAKE_TLS}:tls_mod=rnd,dupsid,sni=www.google.com:tcp_ts=-600000:repeats=6`,
      desync('multidisorder:pos=1,sld+2,midsld+2,endhost-3'),
    ],
    quicRepeats: 6,
  },
  {
    id: 'flowseal-alt-fakedsplit',
    name: 'Flowseal: ALT (fake + fakedsplit)',
    tls: [fake('tcp_ts=-600000:repeats=6'), desync('fakedsplit:pos=1,sld+1,midsld+1:nofake4')],
    quicRepeats: 11,
  },
  {
    id: 'flowseal-alt-hostfake-google',
    name: 'Flowseal: ALT (hostfakesplit www.google.com)',
    tls: [desync('hostfakesplit:host=www.google.com:midhost=midsld-1:tcp_ts=-600000:repeats=4')],
    quicRepeats: 6,
  },
  {
    id: 'flowseal-alt-hostfake-ya',
    name: 'Flowseal: ALT (hostfakesplit ya.ru)',
    tls: [desync('hostfakesplit:host=ya.ru:tcp_ts=-600000:repeats=4')],
    quicRepeats: 6,
  },
  {
    id: 'flowseal-alt-md5',
    name: 'Flowseal: ALT (fake tcp_md5)',
    tls: [fake('tcp_md5:repeats=11')],
    quicRepeats: 11,
  },
];
