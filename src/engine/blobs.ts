import path from 'node:path';

/**
 * Real fake payloads from the official zapret2 v1.0.4 release (files/fake/, MIT, bol-van), shipped in
 * resources/zapret2/fake/ and pinned in provenance.json like the Lua scripts. winws2 gets them as
 * `--blob=<name>:@<absolute path>`; the names may then be used in `blob=` and `seqovl_pattern=`.
 * The map is fixed: no path ever comes from user data or from the preferences file.
 */
export const BLOB_GOOGLE_TLS = 'tls_google';
export const BLOB_GOOGLE_QUIC = 'quic_google';
export const BLOB_STUN = 'stun';

/** Blob name -> file below `<zapret2 root>/fake/`. */
export const FAKE_BLOB_FILES: Readonly<Record<string, string>> = {
  [BLOB_GOOGLE_TLS]: 'tls_clienthello_www_google_com.bin',
  [BLOB_GOOGLE_QUIC]: 'quic_initial_www_google_com.bin',
  [BLOB_STUN]: 'stun.bin',
};

/** The `--blob=` arguments for an absolute zapret2 root. */
export function blobArgs(root: string): string[] {
  return Object.entries(FAKE_BLOB_FILES).map(([name, file]) => `--blob=${name}:@${path.join(root, 'fake', file)}`);
}
