/** Strict parser of `vless://` share links (including Reality and XTLS Vision). Never logs or echoes secrets. */
import { cleanName, CONTROL, fail, formatEndpoint, ok, parseHost, parsePort, type Parsed } from './common';
import { redactSecrets } from './redact';

export const MAX_VLESS_LINK_LENGTH = 4096;

export const VLESS_FINGERPRINTS = [
  'chrome',
  'firefox',
  'safari',
  'ios',
  'android',
  'edge',
  '360',
  'qq',
  'random',
  'randomized',
] as const;
export type VlessFingerprint = (typeof VLESS_FINGERPRINTS)[number];

export type VlessTransport =
  | { type: 'tcp' }
  | { type: 'ws'; path: string; host: string | null }
  | { type: 'grpc'; serviceName: string }
  | { type: 'httpupgrade'; path: string; host: string | null };

export interface VlessProfile {
  name: string;
  uuid: string;
  host: string;
  port: number;
  flow: 'xtls-rprx-vision' | null;
  security: 'reality' | 'tls' | 'none';
  /** TLS server name; required for Reality and TLS. */
  sni: string | null;
  fingerprint: VlessFingerprint | null;
  alpn: string[];
  /** Reality public key (base64url, 32 bytes). */
  publicKey: string | null;
  /** Reality short id (0–16 hex digits, even count). */
  shortId: string;
  transport: VlessTransport;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REALITY_KEY = /^[A-Za-z0-9_-]{43}$/;
const SHORT_ID = /^(?:[0-9a-f]{2}){0,8}$/i;
const ALPN = /^[a-z0-9][a-z0-9./-]{0,30}$/i;
const PATH = /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/]{0,255}$/;
const SERVICE_NAME = /^[A-Za-z0-9\-._~/]{1,128}$/;

const KNOWN_PARAMS = new Set([
  'encryption',
  'security',
  'sni',
  'fp',
  'pbk',
  'sid',
  'spx',
  'flow',
  'type',
  'headerType',
  'path',
  'host',
  'serviceName',
  'mode',
  'alpn',
  'packetEncoding',
  'allowInsecure',
  'insecure',
  'authority',
]);

/**
 * Parses one `vless://uuid@host:port?params#name` link.
 *
 * Unsupported or risky options are rejected with a short Russian message (never containing the secret
 * parts of the link): certificate verification cannot be turned off, unknown transports are refused.
 */
export function parseVlessLink(input: unknown): Parsed<VlessProfile> {
  if (typeof input !== 'string') return fail('Ссылка должна быть строкой.');
  const text = input.trim();
  if (!text) return fail('Вставьте ссылку vless://.');
  if (text.length > MAX_VLESS_LINK_LENGTH) return fail('Ссылка слишком длинная.');
  if (CONTROL.test(text) || /\s/.test(text.split('#', 1)[0]))
    return fail('В ссылке есть пробелы или недопустимые символы.');
  if (!/^vless:\/\//i.test(text)) return fail('Ссылка должна начинаться с vless://.');

  const hashAt = text.indexOf('#');
  const body = hashAt === -1 ? text.slice(8) : text.slice(8, hashAt);
  let fragment = '';
  if (hashAt !== -1) {
    try {
      fragment = decodeURIComponent(text.slice(hashAt + 1));
    } catch {
      return fail('Название профиля в ссылке закодировано неверно.');
    }
  }

  const queryAt = body.indexOf('?');
  const authority = queryAt === -1 ? body : body.slice(0, queryAt);
  const queryText = queryAt === -1 ? '' : body.slice(queryAt + 1);

  const at = authority.indexOf('@');
  if (at <= 0 || authority.indexOf('@', at + 1) !== -1)
    return fail('Ссылка должна иметь вид vless://uuid@сервер:порт.');
  const uuid = authority.slice(0, at);
  if (!UUID.test(uuid)) return fail('UUID в ссылке записан неверно.');

  const hostPort = authority.slice(at + 1);
  let hostText: string;
  let portText: string | undefined;
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close === -1 || hostPort[close + 1] !== ':') return fail('Адрес сервера записан неверно.');
    hostText = hostPort.slice(1, close);
    portText = hostPort.slice(close + 2);
    if (!hostText.includes(':')) return fail('Адрес сервера записан неверно.');
  } else {
    const colon = hostPort.lastIndexOf(':');
    if (colon === -1) return fail('В ссылке не указан порт сервера.');
    hostText = hostPort.slice(0, colon);
    portText = hostPort.slice(colon + 1);
  }
  const host = parseHost(hostText);
  if (!host) return fail('Адрес сервера записан неверно.');
  const port = parsePort(portText);
  if (!port) return fail('Порт сервера должен быть числом от 1 до 65535.');

  const params = new Map<string, string>();
  if (queryText) {
    for (const pair of queryText.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const rawKey = eq === -1 ? pair : pair.slice(0, eq);
      const rawValue = eq === -1 ? '' : pair.slice(eq + 1);
      let key: string;
      let value: string;
      try {
        key = decodeURIComponent(rawKey);
        value = decodeURIComponent(rawValue.replace(/\+/g, '%20'));
      } catch {
        return fail('Параметры ссылки закодированы неверно.');
      }
      if (CONTROL.test(value)) return fail('В параметрах ссылки есть недопустимые символы.');
      if (!KNOWN_PARAMS.has(key)) return fail('В ссылке есть неподдерживаемый параметр.');
      if (params.has(key)) return fail(`Параметр «${key}» указан дважды.`);
      params.set(key, value);
    }
  }
  const get = (key: string): string => params.get(key) ?? '';

  if (get('encryption') && get('encryption') !== 'none') return fail('Поддерживается только encryption=none.');
  if (get('allowInsecure') === '1' || get('allowInsecure').toLowerCase() === 'true' || get('insecure') === '1')
    return fail('Отключение проверки сертификата не поддерживается.');

  const flowText = get('flow');
  if (flowText && flowText !== 'xtls-rprx-vision') return fail('Поддерживается только flow=xtls-rprx-vision.');
  const flow = flowText ? 'xtls-rprx-vision' : null;

  const securityText = get('security') || 'none';
  if (securityText !== 'reality' && securityText !== 'tls' && securityText !== 'none')
    return fail('Поддерживается security=reality, tls или none.');
  const security = securityText;
  if (flow && security === 'none') return fail('flow xtls-rprx-vision требует TLS или Reality.');

  const typeText = get('type') === 'raw' ? 'tcp' : get('type') || 'tcp';
  if (get('headerType') && get('headerType') !== 'none') return fail('Поддерживается только headerType=none.');

  let sni: string | null = null;
  if (get('sni')) {
    sni = parseHost(get('sni'));
    if (!sni) return fail('Параметр sni записан неверно.');
  } else if (security !== 'none') {
    // The server name defaults to the address when it is a domain; for Reality it must be explicit.
    if (security === 'reality' || /^[\d.:]+$/.test(host)) return fail('В ссылке не указан параметр sni.');
    sni = host;
  }

  let fingerprint: VlessFingerprint | null = null;
  if (get('fp')) {
    if (!(VLESS_FINGERPRINTS as readonly string[]).includes(get('fp'))) return fail('Неизвестный отпечаток fp.');
    fingerprint = get('fp') as VlessFingerprint;
  } else if (security === 'reality') fingerprint = 'chrome';

  let publicKey: string | null = null;
  let shortId = '';
  if (security === 'reality') {
    if (!REALITY_KEY.test(get('pbk')))
      return fail('Параметр pbk (публичный ключ Reality) отсутствует или записан неверно.');
    publicKey = get('pbk');
    shortId = get('sid').toLowerCase();
    if (!SHORT_ID.test(shortId))
      return fail('Параметр sid должен содержать до 16 шестнадцатеричных цифр (чётное число).');
    if (typeText !== 'tcp' && typeText !== 'grpc') return fail('Reality поддерживается только с tcp или grpc.');
  } else if (get('pbk') || get('sid')) return fail('Параметры pbk и sid нужны только для security=reality.');

  const alpn: string[] = [];
  if (get('alpn')) {
    for (const item of get('alpn').split(',')) {
      if (!ALPN.test(item)) return fail('Параметр alpn записан неверно.');
      alpn.push(item);
    }
    if (alpn.length > 4) return fail('Слишком много значений alpn.');
  }

  let transport: VlessTransport;
  const optionalHost = (): Parsed<string | null> => {
    if (!get('host')) return ok(null);
    const parsed = parseHost(get('host'));
    return parsed ? ok(parsed) : fail('Параметр host записан неверно.');
  };
  if (typeText === 'tcp') transport = { type: 'tcp' };
  else if (typeText === 'ws' || typeText === 'httpupgrade') {
    const path = get('path') || '/';
    if (!PATH.test(path)) return fail('Параметр path записан неверно.');
    const hostResult = optionalHost();
    if (!hostResult.ok) return hostResult;
    transport = { type: typeText, path, host: hostResult.value };
  } else if (typeText === 'grpc') {
    const serviceName = get('serviceName');
    if (serviceName && !SERVICE_NAME.test(serviceName)) return fail('Параметр serviceName записан неверно.');
    transport = { type: 'grpc', serviceName };
  } else return fail('Транспорт не поддерживается (доступны tcp, ws, grpc, httpupgrade).');

  return ok({
    name: cleanName(
      /:\/\//.test(fragment) ? '' : redactSecrets(fragment, [uuid, publicKey ?? '', shortId]),
      formatEndpoint(host, port),
    ),
    uuid: uuid.toLowerCase(),
    host,
    port,
    flow,
    security,
    sni,
    fingerprint,
    alpn,
    publicKey,
    shortId,
    transport,
  });
}

/** A short description without secrets, e.g. "Reality · xtls-rprx-vision · tcp". */
export function describeVless(profile: VlessProfile): string {
  const parts = [profile.security === 'reality' ? 'Reality' : profile.security === 'tls' ? 'TLS' : 'без TLS'];
  if (profile.flow) parts.push(profile.flow);
  parts.push(profile.transport.type);
  return parts.join(' · ');
}
