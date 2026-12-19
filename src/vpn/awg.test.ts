import { describe, expect, it } from 'vitest';
import { parseAwgConfig, serializeAwgConfig } from './awg';

const KEY_A = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1eF3hJ5lM7oP9s=';
const KEY_B = 'Zy8xW6vU4tS2rQ0pO8nM6lK4jI2hG0fE8dC6bA4zY2x=';
const KEY_C = 'qW3eR5tY7uI9oP1aS3dF5gH7jK9lZ1xC3vB5nM7qW9e=';

const valid = `# Name = Мой AWG
[Interface]
PrivateKey = ${KEY_A}
Address = 10.8.1.2/32, fd00::2/128
DNS = 1.1.1.1, 8.8.8.8
MTU = 1280
Jc = 5
Jmin = 10
Jmax = 50
S1 = 90
S2 = 120
H1 = 1234567891
H2 = 1234567892
H3 = 1234567893
H4 = 1234567894

[Peer]
PublicKey = ${KEY_B}
PresharedKey = ${KEY_C}
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = awg.example.com:51820
PersistentKeepalive = 25
`;

const without = (text: string, key: string) =>
  text
    .split('\n')
    .filter((line) => !line.startsWith(`${key} =`))
    .join('\n');
const replace = (text: string, key: string, value: string) =>
  text
    .split('\n')
    .map((line) => (line.startsWith(`${key} =`) ? `${key} = ${value}` : line))
    .join('\n');

describe('parseAwgConfig', () => {
  it('parses a full AmneziaWG config', () => {
    const result = parseAwgConfig(valid);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.name).toBe('Мой AWG');
    expect(result.value.addresses).toEqual(['10.8.1.2/32', 'fd00::2/128']);
    expect(result.value.dns).toEqual(['1.1.1.1', '8.8.8.8']);
    expect(result.value.mtu).toBe(1280);
    expect(result.value.obfuscation).toMatchObject({
      jc: 5,
      jmin: 10,
      jmax: 50,
      s1: 90,
      s2: 120,
      h1: '1234567891',
      h4: '1234567894',
    });
    expect(result.value.host).toBe('awg.example.com');
    expect(result.value.port).toBe(51820);
    expect(result.value.keepalive).toBe(25);
  });

  it('round-trips through serializeAwgConfig', () => {
    const first = parseAwgConfig(valid);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const text = serializeAwgConfig(first.value);
    const second = parseAwgConfig(text, 'x');
    expect(second.ok && second.value).toEqual({ ...first.value, name: 'x' });
    expect(text).not.toContain('# Name');
  });

  it('accepts AWG 2.0 fields: S3, S4, header ranges and signatures', () => {
    const text = replace(valid, 'H1', '100-200')
      .replace('S2 = 120', 'S2 = 120\nS3 = 20\nS4 = 10')
      .replace('H4 = 1234567894', 'H4 = 1234567894\nI1 = <b 0xc7000000><r 16><t>');
    const result = parseAwgConfig(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.obfuscation.h1).toBe('100-200');
      expect(result.value.obfuscation.s3).toBe(20);
      expect(result.value.obfuscation.signatures).toEqual(['<b 0xc7000000><r 16><t>']);
      expect(serializeAwgConfig(result.value)).toContain('I1 = <b 0xc7000000><r 16><t>');
    }
  });

  it('accepts a bracketed IPv6 endpoint and defaults the name to the endpoint', () => {
    const result = parseAwgConfig(
      replace(without(valid, '# Name'), 'Endpoint', '[2001:db8::5]:443').replace(/^# Name.*\n/, ''),
    );
    expect(result.ok && result.value.host).toBe('2001:db8::5');
    expect(result.ok && result.value.name).toBe('[2001:db8::5]:443');
  });

  const dangerous = [
    'PostUp = calc.exe',
    'PreUp = x',
    'PostDown = x',
    'PreDown = x',
    'SaveConfig = true',
    'Table = off',
    'FwMark = 1',
  ];
  it.each(dangerous)('rejects the host-changing key %s', (line) => {
    const result = parseAwgConfig(valid.replace('MTU = 1280', `MTU = 1280\n${line}`));
    expect(result.ok).toBe(false);
  });

  const cases: Array<[string, string]> = [
    ['plain WireGuard config (no Jc)', without(valid, 'Jc')],
    ['missing H3', without(valid, 'H3')],
    ['missing S2', without(valid, 'S2')],
    ['bad private key', replace(valid, 'PrivateKey', 'not-a-key')],
    ['bad public key', replace(valid, 'PublicKey', KEY_B.slice(1))],
    ['no address', without(valid, 'Address')],
    ['bad address', replace(valid, 'Address', '10.8.1.999/32')],
    ['prefix too long', replace(valid, 'Address', '10.8.1.2/33')],
    ['hostname DNS', replace(valid, 'DNS', 'dns.example.com')],
    ['MTU too small', replace(valid, 'MTU', '100')],
    ['Jc too large', replace(valid, 'Jc', '129')],
    ['Jc not a number', replace(valid, 'Jc', '5; rm -rf')],
    ['Jmin > Jmax', replace(valid, 'Jmin', '60')],
    ['Jmax over 1280', replace(valid, 'Jmax', '2000')],
    ['S1 + 56 == S2', replace(valid, 'S2', '146')],
    ['S1 too large', replace(valid, 'S1', '1200')],
    ['H below 5', replace(valid, 'H1', '3')],
    ['H overflow', replace(valid, 'H1', '4294967296')],
    ['duplicate H', replace(valid, 'H2', '1234567891')],
    ['bad range', replace(valid, 'H1', '200-100')],
    ['bad signature', valid.replace('H4 = 1234567894', 'H4 = 1234567894\nI1 = $(calc)')],
    ['bad endpoint', replace(valid, 'Endpoint', 'awg.example.com')],
    ['endpoint with path', replace(valid, 'Endpoint', 'awg.example.com/x:51820')],
    ['endpoint port 0', replace(valid, 'Endpoint', 'awg.example.com:0')],
    ['no allowed ips', without(valid, 'AllowedIPs')],
    ['keepalive huge', replace(valid, 'PersistentKeepalive', '99999')],
    ['unknown key', valid.replace('MTU = 1280', 'MTU = 1280\nEvil = 1')],
    ['unknown section', `${valid}\n[Script]\nx = y`],
    ['key outside section', `Jc = 5\n${valid}`],
    ['two peers', `${valid}\n[Peer]\nPublicKey = ${KEY_B}\nAllowedIPs = 10.0.0.0/8\nEndpoint = b.example.com:1`],
    ['two interfaces', `${valid}\n[Interface]\nPrivateKey = ${KEY_A}`],
    ['duplicate key', valid.replace('Jc = 5', 'Jc = 5\nJc = 6')],
    ['line without equals', valid.replace('Jc = 5', 'Jc 5')],
    ['control character', valid.replace('Jc = 5', 'Jc = 5\u0000')],
    ['empty', '   \n'],
    ['too large', `${valid}\n${'#'.repeat(20000)}`],
  ];
  it.each(cases)('rejects: %s', (_label, text) => {
    expect(parseAwgConfig(text).ok).toBe(false);
  });

  it('rejects non-strings and never echoes keys in messages', () => {
    expect(parseAwgConfig(undefined).ok).toBe(false);
    const result = parseAwgConfig(replace(valid, 'PrivateKey', 'not-a-key'));
    expect(!result.ok && result.message).not.toContain('not-a-key');
  });

  it('never copies unvalidated text into the serialised config', () => {
    const result = parseAwgConfig(valid);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const text = serializeAwgConfig(result.value);
      expect(text).not.toMatch(/PostUp|PreUp|Table|# Name/i);
      expect(text.split('\r\n').every((line) => line === '' || /^(\[\w+\]|\w+ = \S.*)$/.test(line))).toBe(true);
    }
  });
});
