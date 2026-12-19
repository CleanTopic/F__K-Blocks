import path from 'node:path';
import { BLOB_GOOGLE_QUIC, BLOB_GOOGLE_TLS, BLOB_STUN } from './blob-names';

/**
 * Payloads from zapret2 v1.0.4 and Flowseal 2.0.0 (see provenance.json), shipped in
 * resources/zapret2/fake/ and pinned in provenance.json like the Lua scripts. winws2 gets them as
 * `--blob=<name>:@<absolute path>`; the names may then be used in `blob=` and `seqovl_pattern=`.
 * The map is fixed: no path ever comes from user data or from the preferences file.
 */
export const FAKE_BLOB_FILES: Readonly<Record<string, string>> = {
  [BLOB_GOOGLE_TLS]: 'tls_clienthello_www_google_com.bin',
  [BLOB_GOOGLE_QUIC]: 'quic_initial_www_google_com.bin',
  [BLOB_STUN]: 'stun.bin',
  fs_google: 'tls_clienthello_www_google_com_3.bin',
  fs_stun: 'stun2.bin',
  fs_sferum: 'tls_clienthello_www_sferum_ru.bin',
  fs_voice: 'ACTIVE_DISCORD_UDP.bin',
  fs_quic_a: 'quic_initial_www_google_com_2.bin',
  fs_quic_b: 'quic_initial_www_google_com_3.bin',
};

/** The `--blob=` arguments for an absolute zapret2 root. */
export function blobArgs(root: string): string[] {
  return Object.entries(FAKE_BLOB_FILES).map(([name, file]) => `--blob=${name}:@${path.join(root, 'fake', file)}`);
}
