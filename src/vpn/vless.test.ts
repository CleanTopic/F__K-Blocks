import { describe, expect, it } from 'vitest';
import { describeVless, parseVlessLink } from './vless';

const UUID = '3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f';
const PBK = 'Zk3tQ0wXb1v9mN7sRpL2dHfYcA8uEoJ5gT4iKxVnW_M';
const reality = `vless://${UUID}@vpn.example.com:443?encryption=none&security=reality&sni=www.microsoft.com&fp=chrome&pbk=${PBK}&sid=6ba85179e30d4fc2&type=tcp&flow=xtls-rprx-vision#My%20Server`;

describe('parseVlessLink', () => {
  it('parses a Reality + Vision link', () => {
    const result = parseVlessLink(reality);
    expect(result).toEqual({
      ok: true,
      value: {
        name: 'My Server',
        uuid: UUID,
        host: 'vpn.example.com',
        port: 443,
        flow: 'xtls-rprx-vision',
        security: 'reality',
        sni: 'www.microsoft.com',
        fingerprint: 'chrome',
        alpn: [],
        publicKey: PBK,
        shortId: '6ba85179e30d4fc2',
        transport: { type: 'tcp' },
      },
    });
    if (result.ok) expect(describeVless(result.value)).toBe('Reality · xtls-rprx-vision · tcp');
  });

  it('accepts an empty short id, IPv4 and bracketed IPv6 servers', () => {
    const base = `encryption=none&security=reality&sni=www.example.com&pbk=${PBK}`;
    const v4 = parseVlessLink(`vless://${UUID}@203.0.113.7:8443?${base}`);
    expect(v4.ok && v4.value.host).toBe('203.0.113.7');
    expect(v4.ok && v4.value.shortId).toBe('');
    expect(v4.ok && v4.value.fingerprint).toBe('chrome');
    const v6 = parseVlessLink(`vless://${UUID}@[2001:db8::1]:443?${base}`);
    expect(v6.ok && v6.value.host).toBe('2001:db8::1');
    expect(v6.ok && v6.value.name).toBe('[2001:db8::1]:443');
  });

  it('parses TLS with websocket and grpc transports', () => {
    const ws = parseVlessLink(
      `vless://${UUID}@cdn.example.com:443?security=tls&type=ws&path=%2Fray&host=cdn.example.com&alpn=h2,http/1.1`,
    );
    expect(ws.ok && ws.value.transport).toEqual({ type: 'ws', path: '/ray', host: 'cdn.example.com' });
    expect(ws.ok && ws.value.sni).toBe('cdn.example.com');
    expect(ws.ok && ws.value.alpn).toEqual(['h2', 'http/1.1']);
    const grpc = parseVlessLink(`vless://${UUID}@cdn.example.com:443?security=tls&type=grpc&serviceName=svc`);
    expect(grpc.ok && grpc.value.transport).toEqual({ type: 'grpc', serviceName: 'svc' });
  });

  it('lower-cases the uuid and strips control characters from the name', () => {
    const result = parseVlessLink(`vless://${UUID.toUpperCase()}@a.example.com:1?security=tls#%E2%80%AEevil%0Aname`);
    expect(result.ok && result.value.uuid).toBe(UUID);
    expect(result.ok && result.value.name).not.toMatch(/[\n\u202e]/);
  });

  const bad: Array<[string, unknown]> = [
    ['not a string', 42],
    ['empty', '   '],
    ['wrong scheme', `vmess://${UUID}@a.example.com:443`],
    ['spaces', `vless://${UUID}@a.example.com:443?security=tls #x y`],
    ['newline injection', `vless://${UUID}@a.example.com:443\n--config`],
    ['too long', `vless://${UUID}@a.example.com:443?sni=${'a'.repeat(5000)}`],
    ['bad uuid', 'vless://not-a-uuid@a.example.com:443'],
    ['no port', `vless://${UUID}@a.example.com`],
    ['port 0', `vless://${UUID}@a.example.com:0`],
    ['port 70000', `vless://${UUID}@a.example.com:70000`],
    ['host with slash', `vless://${UUID}@a.example.com/x:443`],
    ['host with path traversal', `vless://${UUID}@../../etc:443`],
    ['two @', `vless://${UUID}@a@b.example.com:443`],
    ['unicode host', `vless://${UUID}@пример.рф:443?security=tls`],
    ['bad ipv4', `vless://${UUID}@999.1.1.1:443`],
    ['unknown param', `vless://${UUID}@a.example.com:443?security=tls&extra=1`],
    ['duplicate param', `vless://${UUID}@a.example.com:443?security=tls&security=none`],
    ['encryption', `vless://${UUID}@a.example.com:443?encryption=aes`],
    ['allowInsecure', `vless://${UUID}@a.example.com:443?security=tls&allowInsecure=1`],
    ['bad flow', `vless://${UUID}@a.example.com:443?security=tls&flow=xtls-rprx-origin`],
    ['flow without tls', `vless://${UUID}@a.example.com:443?flow=xtls-rprx-vision`],
    ['reality without pbk', `vless://${UUID}@a.example.com:443?security=reality&sni=a.example.com`],
    ['reality bad pbk', `vless://${UUID}@a.example.com:443?security=reality&sni=a.example.com&pbk=short`],
    ['reality without sni', `vless://${UUID}@a.example.com:443?security=reality&pbk=${PBK}`],
    ['bad sid', `vless://${UUID}@a.example.com:443?security=reality&sni=a.example.com&pbk=${PBK}&sid=xyz`],
    ['odd sid', `vless://${UUID}@a.example.com:443?security=reality&sni=a.example.com&pbk=${PBK}&sid=abc`],
    ['pbk without reality', `vless://${UUID}@a.example.com:443?security=tls&pbk=${PBK}`],
    ['unknown fingerprint', `vless://${UUID}@a.example.com:443?security=tls&fp=netscape`],
    ['unsupported transport', `vless://${UUID}@a.example.com:443?security=tls&type=kcp`],
    ['reality over ws', `vless://${UUID}@a.example.com:443?security=reality&sni=a.example.com&pbk=${PBK}&type=ws`],
    ['bad path', `vless://${UUID}@a.example.com:443?security=tls&type=ws&path=ray`],
    ['bad percent encoding', `vless://${UUID}@a.example.com:443?security=tls&sni=%E0%A4%A`],
    ['control char in param', `vless://${UUID}@a.example.com:443?security=tls&path=%00`],
  ];
  it.each(bad)('rejects: %s', (_label, input) => {
    expect(parseVlessLink(input).ok).toBe(false);
  });

  it('never echoes the secret parts of a rejected link', () => {
    const result = parseVlessLink(
      `vless://${UUID}@a.example.com:443?security=reality&sni=a.example.com&pbk=${PBK}&sid=zz`,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).not.toContain(PBK);
      expect(result.message).not.toContain(UUID);
    }
  });
});
