/**
 * Strict parser and serialiser of AmneziaWG client configs (WireGuard .conf plus the obfuscation parameters
 * Jc, Jmin, Jmax, S1, S2, H1–H4 and the 2.0 additions S3, S4, I1–I5).
 *
 * Only a fixed set of keys is accepted. Everything that lets a config run commands or change routing on the
 * host (PreUp/PostUp/PreDown/PostDown/SaveConfig/Table) is rejected, and the text handed to the tunnel service is
 * always re-generated from the validated fields, never copied from the input.
 */
import { cleanName, fail, formatEndpoint, isIpv6, ok, parseHost, parsePort, type Parsed } from './common';

export const MAX_AWG_CONFIG_LENGTH = 16 * 1024;

export interface AwgObfuscation {
  jc: number;
  jmin: number;
  jmax: number;
  s1: number;
  s2: number;
  s3: number | null;
  s4: number | null;
  /** Header types; a plain number ("123456") or, for AWG 2.0, a range ("100-200"). */
  h1: string;
  h2: string;
  h3: string;
  h4: string;
  /** Signature packets I1–I5 (AWG 2.0), already validated tag strings. */
  signatures: string[];
}

export interface AwgProfile {
  name: string;
  privateKey: string;
  addresses: string[];
  dns: string[];
  mtu: number | null;
  obfuscation: AwgObfuscation;
  publicKey: string;
  presharedKey: string | null;
  allowedIps: string[];
  host: string;
  port: number;
  keepalive: number | null;
}

const KEY = /^[A-Za-z0-9+/]{43}=$/;
const DANGEROUS = new Set(['preup', 'postup', 'predown', 'postdown', 'saveconfig', 'table', 'fwmark']);
const INTERFACE_KEYS = new Set([
  'privatekey',
  'address',
  'dns',
  'mtu',
  'listenport',
  'jc',
  'jmin',
  'jmax',
  's1',
  's2',
  's3',
  's4',
  'h1',
  'h2',
  'h3',
  'h4',
  'i1',
  'i2',
  'i3',
  'i4',
  'i5',
]);
const PEER_KEYS = new Set(['publickey', 'presharedkey', 'allowedips', 'endpoint', 'persistentkeepalive']);
/** AWG 2.0 signature syntax: a sequence of <b 0x..>, <r N>, <rc N>, <rd N>, <t> tags. */
const SIGNATURE = /^(?:<(?:b 0x(?:[0-9a-fA-F]{2}){1,512}|r \d{1,4}|rc \d{1,4}|rd \d{1,4}|t)>){1,16}$/;

function parseInt0(text: string, min: number, max: number): number | null {
  if (!/^\d{1,10}$/.test(text)) return null;
  const value = Number(text);
  return value >= min && value <= max ? value : null;
}

const isIpv4 = (text: string): boolean => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(text) && parseHost(text) !== null;

function parseCidr(text: string): string | null {
  const slash = text.indexOf('/');
  const address = slash === -1 ? text : text.slice(0, slash);
  const v6 = address.includes(':');
  if (!(v6 ? isIpv6(address) : isIpv4(address))) return null;
  const shown = v6 ? address.toLowerCase() : address;
  if (slash === -1) return `${shown}/${v6 ? 128 : 32}`;
  const prefix = parseInt0(text.slice(slash + 1), 0, v6 ? 128 : 32);
  return prefix === null ? null : `${shown}/${prefix}`;
}

function parseIp(text: string): string | null {
  if (text.includes(':')) return isIpv6(text) ? text.toLowerCase() : null;
  return isIpv4(text) ? text : null;
}

/** A comma separated list with 1..max items. */
function splitList(text: string, max: number): string[] | null {
  const items = text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 && items.length <= max ? items : null;
}

function parseHeader(text: string): string | null {
  const single = /^(\d{1,10})$/.exec(text);
  if (single) {
    const value = Number(single[1]);
    return value >= 5 && value <= 0xffffffff ? String(value) : null;
  }
  const range = /^(\d{1,10})-(\d{1,10})$/.exec(text);
  if (range) {
    const [low, high] = [Number(range[1]), Number(range[2])];
    return low >= 5 && low <= high && high <= 0xffffffff ? `${low}-${high}` : null;
  }
  return null;
}

type Section = Record<string, string>;

export function parseAwgConfig(input: unknown, nameHint?: string): Parsed<AwgProfile> {
  if (typeof input !== 'string') return fail('Конфигурация должна быть текстом.');
  if (!input.trim()) return fail('Вставьте конфигурацию AmneziaWG.');
  if (input.length > MAX_AWG_CONFIG_LENGTH) return fail('Конфигурация слишком большая.');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input))
    return fail('В конфигурации есть недопустимые символы.');

  const interfaces: Section[] = [];
  const peers: Section[] = [];
  let current: Section | null = null;
  let comment: string | null = null;
  const lines = input.split(/\r\n|\n|\r/);
  if (lines.length > 200) return fail('В конфигурации слишком много строк.');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#') || line.startsWith(';')) {
      // "# Name = My server" is how some clients keep the profile name.
      const named = /^[#;]\s*name\s*=\s*(.+)$/i.exec(line);
      if (named && comment === null) comment = named[1];
      continue;
    }
    const header = /^\[([A-Za-z]+)\]$/.exec(line);
    if (header) {
      const section = header[1].toLowerCase();
      current = {};
      if (section === 'interface') interfaces.push(current);
      else if (section === 'peer') peers.push(current);
      else return fail(`Раздел [${header[1].slice(0, 20)}] не поддерживается.`);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0 || !current) return fail('Строка конфигурации записана неверно.');
    const rawKey = line.slice(0, eq).trim();
    const key = rawKey.toLowerCase();
    // Trailing comments are not part of the WireGuard format; the value is taken as is.
    const value = line.slice(eq + 1).trim();
    if (DANGEROUS.has(key))
      return fail(`Параметр ${rawKey.slice(0, 20)} запрещён: он запускает команды или меняет маршруты.`);
    const allowed = interfaces.includes(current) ? INTERFACE_KEYS : PEER_KEYS;
    if (!allowed.has(key)) return fail(`Параметр «${rawKey.slice(0, 30)}» не поддерживается.`);
    if (key in current) return fail(`Параметр «${key}» указан дважды.`);
    current[key] = value;
  }
  if (interfaces.length !== 1) return fail('В конфигурации должен быть ровно один раздел [Interface].');
  if (peers.length !== 1) return fail('Поддерживается ровно один раздел [Peer].');
  const iface = interfaces[0];
  const peer = peers[0];

  if (!KEY.test(iface.privatekey ?? '')) return fail('PrivateKey отсутствует или записан неверно.');
  if (!KEY.test(peer.publickey ?? '')) return fail('PublicKey сервера отсутствует или записан неверно.');
  let presharedKey: string | null = null;
  if (peer.presharedkey !== undefined) {
    if (!KEY.test(peer.presharedkey)) return fail('PresharedKey записан неверно.');
    presharedKey = peer.presharedkey;
  }

  const addressList = splitList(iface.address ?? '', 4);
  if (!addressList) return fail('Address отсутствует или записан неверно.');
  const addresses: string[] = [];
  for (const item of addressList) {
    const cidr = parseCidr(item);
    if (!cidr) return fail('Address записан неверно.');
    addresses.push(cidr);
  }

  const dns: string[] = [];
  if (iface.dns !== undefined) {
    const list = splitList(iface.dns, 4);
    if (!list) return fail('DNS записан неверно.');
    for (const item of list) {
      const ip = parseIp(item);
      if (!ip) return fail('DNS должен содержать IP-адреса.');
      dns.push(ip);
    }
  }

  let mtu: number | null = null;
  if (iface.mtu !== undefined) {
    mtu = parseInt0(iface.mtu, 576, 1500);
    if (mtu === null) return fail('MTU должен быть числом от 576 до 1500.');
  }
  if (iface.listenport !== undefined && parsePort(iface.listenport) === null)
    return fail('ListenPort записан неверно.');

  const need = (key: string, min: number, max: number, label: string): Parsed<number> => {
    const raw = iface[key];
    if (raw === undefined) return fail(`Не указан параметр ${label}: это не конфигурация AmneziaWG.`);
    const value = parseInt0(raw, min, max);
    return value === null ? fail(`${label} должен быть числом от ${min} до ${max}.`) : ok(value);
  };
  const jc = need('jc', 0, 128, 'Jc');
  if (!jc.ok) return jc;
  const jmin = need('jmin', 0, 1280, 'Jmin');
  if (!jmin.ok) return jmin;
  const jmax = need('jmax', 0, 1280, 'Jmax');
  if (!jmax.ok) return jmax;
  if (jmin.value > jmax.value) return fail('Jmin не может быть больше Jmax.');
  const s1 = need('s1', 0, 1132, 'S1');
  if (!s1.ok) return s1;
  const s2 = need('s2', 0, 1188, 'S2');
  if (!s2.ok) return s2;
  if (s1.value + 56 === s2.value) return fail('S1 + 56 не должно равняться S2.');
  let s3: number | null = null;
  let s4: number | null = null;
  if (iface.s3 !== undefined) {
    s3 = parseInt0(iface.s3, 0, 1280);
    if (s3 === null) return fail('S3 должен быть числом от 0 до 1280.');
  }
  if (iface.s4 !== undefined) {
    s4 = parseInt0(iface.s4, 0, 1280);
    if (s4 === null) return fail('S4 должен быть числом от 0 до 1280.');
  }

  const headers: string[] = [];
  for (const key of ['h1', 'h2', 'h3', 'h4']) {
    if (iface[key] === undefined)
      return fail(`Не указан параметр ${key.toUpperCase()}: это не конфигурация AmneziaWG.`);
    const header = parseHeader(iface[key]);
    if (!header) return fail(`${key.toUpperCase()} должен быть числом от 5 до 4294967295 (или диапазоном).`);
    headers.push(header);
  }
  if (new Set(headers).size !== 4) return fail('Значения H1–H4 должны различаться.');

  const signatures: string[] = [];
  for (const key of ['i1', 'i2', 'i3', 'i4', 'i5']) {
    const value = iface[key];
    if (value === undefined || value === '') continue;
    if (!SIGNATURE.test(value)) return fail(`${key.toUpperCase()} записан неверно.`);
    signatures.push(value);
  }

  const allowedList = splitList(peer.allowedips ?? '', 16);
  if (!allowedList) return fail('AllowedIPs отсутствует или записан неверно.');
  const allowedIps: string[] = [];
  for (const item of allowedList) {
    const cidr = parseCidr(item);
    if (!cidr) return fail('AllowedIPs записан неверно.');
    allowedIps.push(cidr);
  }

  const endpoint = peer.endpoint ?? '';
  let hostText: string;
  let portText: string;
  if (endpoint.startsWith('[')) {
    const close = endpoint.indexOf(']');
    if (close === -1 || endpoint[close + 1] !== ':') return fail('Endpoint записан неверно.');
    hostText = endpoint.slice(1, close);
    portText = endpoint.slice(close + 2);
  } else {
    const colon = endpoint.lastIndexOf(':');
    if (colon === -1) return fail('Endpoint должен иметь вид сервер:порт.');
    hostText = endpoint.slice(0, colon);
    portText = endpoint.slice(colon + 1);
  }
  const host = parseHost(hostText);
  if (!host) return fail('Адрес сервера в Endpoint записан неверно.');
  const port = parsePort(portText);
  if (!port) return fail('Порт в Endpoint должен быть числом от 1 до 65535.');

  let keepalive: number | null = null;
  if (peer.persistentkeepalive !== undefined) {
    keepalive = parseInt0(peer.persistentkeepalive, 0, 65535);
    if (keepalive === null) return fail('PersistentKeepalive должен быть числом от 0 до 65535.');
  }

  return ok({
    name: cleanName(comment ?? nameHint, formatEndpoint(host, port)),
    privateKey: iface.privatekey,
    addresses,
    dns,
    mtu,
    obfuscation: {
      jc: jc.value,
      jmin: jmin.value,
      jmax: jmax.value,
      s1: s1.value,
      s2: s2.value,
      s3,
      s4,
      h1: headers[0],
      h2: headers[1],
      h3: headers[2],
      h4: headers[3],
      signatures,
    },
    publicKey: peer.publickey,
    presharedKey,
    allowedIps,
    host,
    port,
    keepalive,
  });
}

/** The config text for the tunnel service, built only from validated fields. */
export function serializeAwgConfig(profile: AwgProfile): string {
  const o = profile.obfuscation;
  const lines = ['[Interface]', `PrivateKey = ${profile.privateKey}`, `Address = ${profile.addresses.join(', ')}`];
  if (profile.dns.length) lines.push(`DNS = ${profile.dns.join(', ')}`);
  if (profile.mtu !== null) lines.push(`MTU = ${profile.mtu}`);
  lines.push(`Jc = ${o.jc}`, `Jmin = ${o.jmin}`, `Jmax = ${o.jmax}`, `S1 = ${o.s1}`, `S2 = ${o.s2}`);
  if (o.s3 !== null) lines.push(`S3 = ${o.s3}`);
  if (o.s4 !== null) lines.push(`S4 = ${o.s4}`);
  lines.push(`H1 = ${o.h1}`, `H2 = ${o.h2}`, `H3 = ${o.h3}`, `H4 = ${o.h4}`);
  o.signatures.forEach((signature, index) => lines.push(`I${index + 1} = ${signature}`));
  lines.push('', '[Peer]', `PublicKey = ${profile.publicKey}`);
  if (profile.presharedKey) lines.push(`PresharedKey = ${profile.presharedKey}`);
  lines.push(
    `AllowedIPs = ${profile.allowedIps.join(', ')}`,
    `Endpoint = ${formatEndpoint(profile.host, profile.port)}`,
  );
  if (profile.keepalive !== null) lines.push(`PersistentKeepalive = ${profile.keepalive}`);
  return `${lines.join('\r\n')}\r\n`;
}

export function describeAwg(profile: AwgProfile): string {
  return `AmneziaWG · Jc ${profile.obfuscation.jc}`;
}
