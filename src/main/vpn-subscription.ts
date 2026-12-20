import { lookup } from 'node:dns';
import { get } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { redactSecrets } from '../vpn/redact';
import { cleanName, CONTROL, fail, ok, type Parsed } from '../vpn/common';
import { parseVlessLink, type VlessProfile } from '../vpn/vless';
import { MAX_VPN_IMPORT_BYTES as MAX_BYTES } from '../shared/vpn';

const blocked = new BlockList();
for (const subnet of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]) {
  const [address, bits] = subnet.split('/');
  blocked.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4');
}

export function publicAddress(address: string): boolean {
  if (isIP(address) === 4) return !blocked.check(address);
  return isIP(address) === 6 && /^[23]/.test(address) && !blocked.check(address, 'ipv6');
}

// Validate the addresses returned directly to the socket, so DNS cannot change between check and connect.
const publicLookup: LookupFunction = (hostname, options, done) => {
  lookup(hostname, { all: true }, (error, addresses) => {
    if (error || !addresses.length || !addresses.every(({ address }) => publicAddress(address))) {
      done(new Error('Invalid address'), '');
      return;
    }
    const first = addresses[0];
    done(null, options.all ? addresses : first.address, first.family);
  });
};

export function subscriptionTitle(input: string, title?: string, fallbackName?: string) {
  const url = new URL(input);
  const fallback = fallbackName ?? cleanName(redactSecrets(url.hostname), 'VLESS');
  if (!title) return fallback;
  const decoded =
    !fallbackName && /^base64:/i.test(title) ? Buffer.from(title.slice(7), 'base64').toString('utf8') : title;
  if (/:\/\/|\uFFFD/.test(decoded)) return fallback;
  return cleanName(redactSecrets(decoded, [...url.pathname.split('/'), ...url.searchParams.values()]), fallback);
}

export async function downloadSubscription(input: string): Promise<Parsed<{ text: string; title: string }>> {
  if (input.length > 8192 || CONTROL.test(input) || /\s/.test(input)) return fail('Некорректная ссылка подписки.');
  try {
    const signal = AbortSignal.timeout(15000);
    let url = new URL(input);
    const fallback = cleanName(redactSecrets(url.hostname), 'VLESS');
    const visited = new Set<string>();
    for (;;) {
      url.hash = '';
      if (visited.has(url.href) || visited.size >= 6) return fail('Слишком много перенаправлений подписки.');
      visited.add(url.href);
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (
        url.href.length > 8192 ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        (isIP(host) ? !publicAddress(host) : !host.includes('.') || /\.(localhost|local|internal)\.?$/i.test(host))
      )
        return fail('Нужна HTTPS-ссылка подписки на публичном сервере.');
      const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
        get(
          url,
          {
            agent: false,
            lookup: publicLookup,
            signal,
            headers: { 'User-Agent': 'F__K-Blocks', 'Accept-Encoding': 'identity' },
          },
          resolve,
        ).on('error', reject);
      });
      if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
        const location = response.headers.location;
        response.destroy();
        if (!location || CONTROL.test(location))
          return fail('Сервер подписки не указал корректный адрес перенаправления.');
        // Revalidate every destination and its DNS. Never copy credentials, cookies or the original query.
        url = new URL(location, url);
        continue;
      }
      if (response.statusCode !== 200) {
        response.destroy();
        return fail('Подписка недоступна. Проверьте HTTPS-ссылку и срок действия.');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        if (size > MAX_BYTES) return fail('Размер подписки превышает 1 МиБ.');
        chunks.push(chunk);
      }
      const title = response.headers['profile-title'];
      let name = subscriptionTitle(input, typeof title === 'string' ? title : undefined);
      for (const address of visited) if (address !== input) name = subscriptionTitle(address, name, fallback);
      return ok({
        text: Buffer.concat(chunks).toString('utf8'),
        title: name,
      });
    }
  } catch {
    return fail('Не удалось загрузить подписку. Проверьте адрес и подключение к сети.');
  }
}

export function parseSubscription(
  input: string,
): Parsed<{ links: { source: string; profile: VlessProfile }[]; skipped: number }> {
  if (Buffer.byteLength(input) > MAX_BYTES) return fail('Размер подписки превышает 1 МиБ.');
  let text = input.trim();
  if (!text.includes('://')) {
    const encoded = text.replace(/\s/g, '');
    if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded) && encoded.length % 4 !== 1)
      text = Buffer.from(encoded, 'base64').toString('utf8').trim();
  }
  const links = [];
  let skipped = 0;
  let reason = '';
  for (const raw of text.split(/[\r\n]+/)) {
    const source = raw.trim();
    if (!source || source.startsWith('#')) continue;
    const parsed = parseVlessLink(source);
    if (parsed.ok) links.push({ source, profile: parsed.value });
    else {
      skipped++;
      if (/^vless:\/\//i.test(source)) reason = parsed.message;
    }
  }
  if (!links.length)
    return fail(reason || 'Вставьте ссылку vless://, список VLESS, HTTPS-подписку или конфигурацию AmneziaWG.');
  return ok({ links, skipped });
}
