/**
 * Update check: pure logic shared by the main process and the settings parser.
 * No Node/Electron imports. Everything that comes from the network is validated here.
 */
import type { ReleaseInfo } from './contracts';

export const RELEASES_API_URL = 'https://api.github.com/repos/CleanTopic/F__K-Blocks/releases/latest';
/** Only pages below this prefix may be opened from the update banner. */
export const RELEASE_URL_PREFIX = 'https://github.com/CleanTopic/F__K-Blocks/releases/';

/** Delay after start before the automatic check, so it never competes with the strategy selection. */
export const UPDATE_CHECK_DELAY_MS = 8000;
/** Automatic checks run at most once per this period. */
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const UPDATE_REQUEST_TIMEOUT_MS = 10_000;
/** Responses larger than this are not parsed (a release body is at most ~125k characters). */
export const UPDATE_MAX_RESPONSE_CHARS = 400_000;

const MAX_TAG_LENGTH = 64;
const MAX_URL_LENGTH = 300;
export const MAX_NOTES_LENGTH = 1500;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  /** Pre-release identifier ("beta.1"), null for a final release. */
  prerelease: string | null;
}

const VERSION_PATTERN =
  /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z][0-9A-Za-z.-]{0,31}))?(?:\+[0-9A-Za-z.-]{1,32})?$/;

/** Parses "1.2.3", "v1.2.3", "1.2.3-beta.1" (build metadata is ignored); null for anything else. */
export function parseVersion(input: unknown): ParsedVersion | null {
  if (typeof input !== 'string' || input.length > MAX_TAG_LENGTH) return null;
  const match = VERSION_PATTERN.exec(input.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

/** Negative when a < b, zero when equal, positive when a > b. A pre-release is lower than its release. */
export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease < b.prerelease ? -1 : 1;
}

/** True when `latest` is a valid version strictly newer than `current` (both may carry a "v"). */
export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  return a !== null && b !== null && compareVersions(a, b) > 0;
}

/** Accepts only https://github.com/CleanTopic/F__K-Blocks/releases/... without credentials or tricks. */
export function isReleaseUrl(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > MAX_URL_LENGTH || !input.startsWith(RELEASE_URL_PREFIX)) return false;
  if (Array.from(input).some((char) => char <= ' ' || char === '\u007f' || char === '\\')) return false;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return false;
  }
  // The WHATWG parser resolves "/../" and encoded dots; the normalised form must still be inside releases/.
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname === 'github.com' &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.href.startsWith(RELEASE_URL_PREFIX)
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Release notes are shown as plain text: control characters are dropped, the length is capped. */
export function sanitizeNotes(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const text = Array.from(input.replace(/\r\n?/g, '\n'))
    .filter((char) => char === '\n' || char === '\t' || (char >= ' ' && char !== '\u007f'))
    .join('')
    .trim();
  if (!text) return undefined;
  return text.length > MAX_NOTES_LENGTH ? `${text.slice(0, MAX_NOTES_LENGTH).trimEnd()}…` : text;
}

/** Validates a stored or received release; null when it is unusable. The version is normalised ("1.2.3"). */
export function normalizeRelease(input: unknown): ReleaseInfo | null {
  if (!isRecord(input)) return null;
  const parsed = parseVersion(input.version);
  if (!parsed || parsed.prerelease !== null || !isReleaseUrl(input.url)) return null;
  const release: ReleaseInfo = { version: `${parsed.major}.${parsed.minor}.${parsed.patch}`, url: input.url };
  const notes = sanitizeNotes(input.notes);
  if (notes) release.notes = notes;
  return release;
}

/**
 * Turns a GitHub "latest release" API response into a release.
 * Drafts, pre-releases, unparsable tags and foreign `html_url` values yield null.
 */
export function parseLatestRelease(payload: unknown): ReleaseInfo | null {
  if (!isRecord(payload)) return null;
  if (payload.draft !== false || payload.prerelease !== false) return null;
  if (typeof payload.tag_name !== 'string') return null;
  return normalizeRelease({ version: payload.tag_name, url: payload.html_url, notes: payload.body });
}
