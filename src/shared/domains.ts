/**
 * Strict normalisation of user-supplied domain names and probe URLs.
 *
 * Everything here is pure (no Node or Electron imports) so the same rules can run in main, tests
 * and the renderer. The main process is the authority: it re-validates whatever the renderer sends.
 *
 * A normalised domain is lower-case ASCII (IDN converted to punycode), 2+ labels, and is safe to
 * write into a hostlist file: it never contains whitespace, control characters, separators or
 * anything starting with "-".
 */

export const MAX_INPUT_LENGTH = 300;
export const MAX_DOMAIN_LENGTH = 253;
export const MAX_LABEL_LENGTH = 63;
export const MAX_URL_LENGTH = 300;

/** Pseudo top-level names that never resolve on the public internet. */
const RESERVED_TLDS = new Set(['localhost', 'local', 'internal', 'lan', 'invalid', 'home', 'corp', 'arpa']);

/** Input is restricted to Unicode letters, digits, dots and hyphens before any conversion happens. */
const ALLOWED_INPUT = /^[\p{L}\p{N}.-]+$/u;
const ASCII_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export type DomainResult = { ok: true; domain: string } | { ok: false; message: string };

const fail = (message: string): DomainResult => ({ ok: false, message });

/** Returns the punycode form of a hostname, or null when the URL parser rejects it. */
function toAscii(host: string): string | null {
  try {
    const url = new URL(`http://${host}/`);
    return url.hostname;
  } catch {
    return null;
  }
}

export function normalizeDomain(input: unknown): DomainResult {
  if (typeof input !== 'string') return fail('Домен должен быть строкой.');
  const raw = input.trim();
  if (!raw) return fail('Домен не указан.');
  if (raw.length > MAX_INPUT_LENGTH) return fail('Слишком длинное значение.');
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.includes('//')) {
    return fail('Укажите только домен, без «https://» и других схем.');
  }
  if (/[/\\?#]/.test(raw)) return fail('Укажите только домен, без пути, параметров и фрагмента.');
  if (/\s/u.test(raw)) return fail('В домене не должно быть пробелов.');
  if (raw.includes(':')) return fail('Укажите домен без порта.');
  if (raw.includes('@')) return fail('В домене не должно быть «@».');
  if (raw.includes('*')) return fail('Маски не нужны: поддомены учитываются автоматически.');
  if (raw.includes('_')) return fail('Символ «_» недопустим в имени домена.');
  if (!ALLOWED_INPUT.test(raw)) return fail('Допустимы только буквы, цифры, точки и дефисы.');
  if (raw.startsWith('.') || raw.endsWith('.')) return fail('Домен не должен начинаться или заканчиваться точкой.');
  if (raw.includes('..')) return fail('В домене не должно быть пустых частей между точками.');

  const ascii = toAscii(raw.normalize('NFC'));
  if (!ascii) return fail('Не удалось преобразовать домен в допустимое имя.');
  const domain = ascii.toLowerCase();

  if (domain.length > MAX_DOMAIN_LENGTH) return fail('Домен длиннее 253 символов.');
  const labels = domain.split('.');
  if (labels.length < 2) return fail('Нужен полный домен, например example.com.');
  for (const label of labels) {
    if (label.length > MAX_LABEL_LENGTH) return fail('Часть домена между точками длиннее 63 символов.');
    if (!ASCII_LABEL.test(label)) return fail('Часть домена не должна начинаться или заканчиваться дефисом.');
  }
  const tld = labels[labels.length - 1];
  if (/^[0-9]+$/.test(tld)) return fail('IP-адреса не поддерживаются, укажите доменное имя.');
  if (RESERVED_TLDS.has(tld)) return fail('Локальные и служебные имена не поддерживаются.');
  return { ok: true, domain };
}

/** True when `host` is `domain` itself or one of its subdomains. */
export function isSameOrSubdomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * Splits free-form text (newlines, commas, semicolons, spaces) into candidate tokens.
 * Whitespace is a separator here, never part of a domain; each token is validated separately.
 */
export function splitDomainList(text: string): string[] {
  return text
    .split(/[\s,;]+/u)
    .map((token) => token.trim())
    .filter(Boolean);
}

export type ProbeUrlResult =
  { ok: true; url: string; hostname: string; scheme: 'http' | 'https'; path: string } | { ok: false; message: string };

/**
 * Validates the optional HTTP probe URL of a custom service.
 * Only http/https on the default ports, no credentials, no fragment, and the host must be one
 * of the service's own domains (or their subdomain).
 */
export function normalizeProbeUrl(input: unknown, serviceDomains: readonly string[]): ProbeUrlResult {
  if (typeof input !== 'string') return { ok: false, message: 'Адрес проверки должен быть строкой.' };
  const raw = input.trim();
  if (raw.length > MAX_URL_LENGTH) return { ok: false, message: 'Адрес проверки слишком длинный.' };
  if (/[\s\p{C}\\]/u.test(raw))
    return { ok: false, message: 'В адресе проверки не должно быть пробелов и управляющих символов.' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: 'Адрес проверки должен выглядеть как https://example.com/.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return { ok: false, message: 'Адрес проверки должен начинаться с http:// или https://.' };
  if (url.username || url.password) return { ok: false, message: 'В адресе проверки не должно быть логина и пароля.' };
  if (url.hash) return { ok: false, message: 'В адресе проверки не должно быть фрагмента (#).' };
  const scheme = url.protocol === 'https:' ? 'https' : 'http';
  // URL drops the default port, so any remaining port is a non-standard one.
  if (url.port) return { ok: false, message: 'Проверка возможна только на стандартных портах 80 и 443.' };
  const host = normalizeDomain(url.hostname.replace(/^\[|\]$/g, ''));
  if (!host.ok) return { ok: false, message: 'Адрес проверки должен содержать доменное имя, а не IP-адрес.' };
  if (!serviceDomains.some((domain) => isSameOrSubdomain(host.domain, domain))) {
    return { ok: false, message: 'Адрес проверки должен вести на один из доменов этого сервиса.' };
  }
  const path = `${url.pathname}${url.search}`;
  return { ok: true, url: `${scheme}://${host.domain}${path}`, hostname: host.domain, scheme, path };
}
