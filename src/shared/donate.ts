/**
 * Donation links. Plain data and pure functions: usable in every process area.
 * The renderer only ever sends an id; the main process resolves the URL here and validates it again.
 */

export type DonateId = 'boosty' | 'donationAlerts';

export const DONATE_IDS: readonly DonateId[] = ['boosty', 'donationAlerts'];

/**
 * TODO (владелец): вставьте ссылки сюда, и только сюда. Пустая строка или неверный адрес — кнопка скрыта.
 * Boosty: https://boosty.to/<автор>; DonationAlerts: https://www.donationalerts.com/r/<автор>.
 */
export const DONATE_LINKS: Readonly<Record<DonateId, string>> = {
  boosty: '',
  donationAlerts: '',
};

const REQUIRED_PREFIX: Readonly<Record<DonateId, { host: string; path: string }>> = {
  boosty: { host: 'boosty.to', path: '/' },
  donationAlerts: { host: 'www.donationalerts.com', path: '/r/' },
};

const MAX_URL_LENGTH = 300;

export function isDonateId(value: unknown): value is DonateId {
  return typeof value === 'string' && (DONATE_IDS as readonly string[]).includes(value);
}

/** Returns the normalised https URL, or null when `input` is not an acceptable link for service `id`. */
export function normalizeDonateUrl(id: DonateId, input: unknown): string | null {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_URL_LENGTH) return null;
  const rule = REQUIRED_PREFIX[id];
  if (!input.startsWith(`https://${rule.host}${rule.path}`)) return null;
  if (Array.from(input).some((char) => char <= ' ' || char === '\u007f' || char === '\\')) return null;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== rule.host ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    !parsed.pathname.startsWith(rule.path)
  ) {
    return null;
  }
  // The path must have a real part after the prefix (an author name), not just the bare prefix.
  if (parsed.pathname.length <= rule.path.length) return null;
  return parsed.href;
}

/** Ids whose configured link is valid, in display order. */
export function availableDonateIds(links: Readonly<Record<DonateId, string>> = DONATE_LINKS): DonateId[] {
  return DONATE_IDS.filter((id) => normalizeDonateUrl(id, links[id]) !== null);
}

/** Looks the URL up by id; null for unknown ids and for missing or invalid links. */
export function resolveDonateUrl(id: unknown, links: Readonly<Record<DonateId, string>> = DONATE_LINKS): string | null {
  return isDonateId(id) ? normalizeDonateUrl(id, links[id]) : null;
}
