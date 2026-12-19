/** Removes secrets from engine output before it is kept or shown. Pure. */

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** WireGuard / Reality keys: 43 base64(url) characters, optionally followed by "=". */
const KEY = /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{43}={0,1}(?![A-Za-z0-9+/_=-])/g;
const KEYED = /\b(PrivateKey|PresharedKey|password|uuid|private_key|public_key|short_id)\b(\s*[=:]\s*)\S+/gi;

/**
 * `secrets` are literal values the caller knows (uuid, keys, short ids); they are removed first so even
 * short ones cannot leak. Everything that merely looks like a key or UUID is removed as well.
 */
export function redactSecrets(line: string, secrets: readonly string[] = []): string {
  let out = line;
  for (const secret of secrets) if (secret.length >= 4) out = out.split(secret).join('***');
  return out.replace(KEYED, '$1$2***').replace(UUID, '***').replace(KEY, '***');
}
