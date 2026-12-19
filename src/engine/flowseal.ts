/**
 * Built-in strategies adapted from Flowseal/zapret-discord-youtube (general.bat and the "general (ALT*).bat" files).
 * Source: https://github.com/Flowseal/zapret-discord-youtube — MIT, Copyright (c) 2024-2026 Flowseal;
 * the zapret2 scripts it builds on are MIT, Copyright (c) 2016-2026 bol-van (see THIRD_PARTY_NOTICES.md).
 *
 * Flowseal 2.x runs the same engine as this app (winws2 with Lua desync), so the techniques carry over directly.
 * Selected Flowseal payloads are pinned in provenance.json.
 * The ALT variants are ported at the level of technique (the same fooling parameters, split positions and
 * overlaps), not byte for byte, and have not been run on Windows. The mapping is in docs/auto-strategy.md.
 */

import { BLOB_GOOGLE_TLS } from './blob-names';

export interface FlowsealVariant {
  id: string;
  name: string;
  /** TLS desync chain (Flowseal's Discord/YouTube/domain profiles share one). */
  tls: string[];
  youtubeTls?: string[];
  quic?: string[];
  voice?: string;
  /** Repeats of the QUIC fake (`fake:blob=quic_google:repeats=N` in Flowseal). */
  quicRepeats: number;
}

const FAKE_TLS = BLOB_GOOGLE_TLS;
const overlap = `seqovl=#${FAKE_TLS}:seqovl_pattern=${FAKE_TLS}`;
const fake = (params: string) => `--lua-desync=fake:blob=${FAKE_TLS}:${params}`;
const desync = (chain: string) => `--lua-desync=${chain}`;

export const FLOWSEAL_VARIANTS: readonly FlowsealVariant[] = [
  {
    id: 'flowseal-alt8',
    voice: 'fs_voice',
    name: 'Flowseal ALT8 (TLS)',
    tls: [desync('fake:blob=fake_default_tls:tcp_seq=2:tcp_ack=-66000:tcp_ts_up:repeats=6')],
    youtubeTls: [desync('fake:blob=fake_default_tls:tcp_seq=2:tcp_ack=-66000:tcp_ts_up:ip_id=zero:repeats=6')],
    quicRepeats: 6,
  },
  {
    id: 'flowseal-alt11',
    name: 'Flowseal ALT11 (TLS)',
    tls: [
      desync('fake:blob=fs_stun:tcp_ts=-600000:repeats=8'),
      desync('fake:blob=fs_sferum:tcp_ts=-600000:repeats=8'),
      desync('multisplit:pos=1:seqovl=661:seqovl_pattern=fs_sferum'),
    ],
    youtubeTls: [
      desync('fake:blob=0x00000000:tcp_seq=-10000:tcp_ack=-66000:ip_id=zero:repeats=7'),
      desync(
        'fake:blob=fake_default_tls:tls_mod=rnd,dupsid,sni=www.google.com:tcp_seq=-10000:tcp_ack=-66000:ip_id=zero:repeats=6',
      ),
      desync('multisplit:pos=sld,sld+3,endhost-1:seqovl=600:seqovl_pattern=fs_google:ip_id=zero'),
    ],
    quicRepeats: 4,
    quic: [
      desync('fake:blob=fs_quic_a:repeats=4'),
      desync('fake:blob=fs_quic_b:repeats=1'),
      desync('udplen:increment=32:min=1200:max=1300'),
    ],
    voice: 'fs_voice',
  },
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
