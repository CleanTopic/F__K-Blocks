import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildClientInitial, clientInitialKeys, isAnswerToInitial } from './quic';

/** Test-only: removes the protection of a client Initial and returns the CRYPTO payload. */
function open(packet: Buffer, dcid: Buffer): { pn: number; plaintext: Buffer; header: Buffer } {
  const { key, iv, hp } = clientInitialKeys(dcid);
  const bytes = Buffer.from(packet);
  let offset = 5;
  const dcidLength = bytes[offset++];
  offset += dcidLength;
  const scidLength = bytes[offset++];
  offset += scidLength;
  expect(bytes[offset++]).toBe(0); // token length
  const length = ((bytes[offset] & 0x3f) << 8) | bytes[offset + 1];
  offset += 2;
  const pnOffset = offset;
  const ecb = crypto.createCipheriv('aes-128-ecb', hp, null);
  ecb.setAutoPadding(false);
  const mask = Buffer.concat([ecb.update(bytes.subarray(pnOffset + 4, pnOffset + 20)), ecb.final()]);
  bytes[0] ^= mask[0] & 0x0f;
  const pnLength = (bytes[0] & 0x03) + 1;
  for (let index = 0; index < pnLength; index++) bytes[pnOffset + index] ^= mask[1 + index];
  const pn = bytes.readUIntBE(pnOffset, pnLength);
  const header = bytes.subarray(0, pnOffset + pnLength);
  const body = bytes.subarray(pnOffset + pnLength, pnOffset + length);
  const nonce = Buffer.from(iv);
  nonce[11] ^= pn & 0xff;
  const decipher = crypto.createDecipheriv('aes-128-gcm', key, nonce);
  decipher.setAAD(header);
  decipher.setAuthTag(body.subarray(body.length - 16));
  const plaintext = Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]);
  return { pn, plaintext, header };
}

describe('RFC 9001 Initial keys', () => {
  it('derives the client Initial keys of the RFC 9001 appendix A example', () => {
    const { key, iv, hp } = clientInitialKeys(Buffer.from('8394c8f03e515708', 'hex'));
    expect(key.toString('hex')).toBe('1f369613dd76d5467730efcbe3b1a22d');
    expect(iv.toString('hex')).toBe('fa044b2f42a3fd3b46fb255c');
    expect(hp.toString('hex')).toBe('9f50449e04a0e810283a1e9933adedd2');
  });
});

describe('buildClientInitial', () => {
  it('builds a 1200-byte long-header Initial that the server can open', () => {
    const { packet, dcid, scid } = buildClientInitial('www.youtube.com');
    expect(packet).toHaveLength(1200);
    expect(packet[0] & 0x80).toBe(0x80); // long header
    expect(packet.readUInt32BE(1) === 0 || (packet[0] & 0x40) === 0x40).toBe(true);
    const opened = open(packet, dcid);
    expect(opened.pn).toBe(0);
    // CRYPTO frame at offset 0 carrying a ClientHello for the name, h3 and QUIC transport parameters.
    expect(opened.plaintext[0]).toBe(0x06);
    expect(opened.plaintext[1]).toBe(0x00);
    const hello = opened.plaintext.toString('latin1');
    expect(hello).toContain('www.youtube.com');
    expect(hello).toContain('h3');
    expect(opened.plaintext.includes(scid)).toBe(true); // initial_source_connection_id
    // The rest is padding.
    expect(opened.plaintext.subarray(-8).every((byte) => byte === 0)).toBe(true);
  });

  it('is random per call and rejects odd host names', () => {
    expect(buildClientInitial('a.example').packet.equals(buildClientInitial('a.example').packet)).toBe(false);
    for (const host of ['', 'a b.example', 'EXAMPLE.com', 'a.example\n', 'exa/mple.com'])
      expect(() => buildClientInitial(host)).toThrow(TypeError);
  });
});

describe('isAnswerToInitial', () => {
  const scid = Buffer.from('0102030405060708', 'hex');
  const reply = (first: number, version: number, dcid: Buffer) => {
    const head = Buffer.alloc(6);
    head[0] = first;
    head.writeUInt32BE(version, 1);
    head[5] = dcid.length;
    return Buffer.concat([head, dcid, Buffer.alloc(20)]);
  };
  it('accepts a server Initial and a Version Negotiation packet addressed to our id', () => {
    expect(isAnswerToInitial(reply(0xc0, 1, scid), scid)).toBe(true);
    expect(isAnswerToInitial(reply(0x80, 0, scid), scid)).toBe(true);
  });
  it('rejects short headers, other versions, other ids and junk', () => {
    expect(isAnswerToInitial(reply(0x40, 1, scid), scid)).toBe(false);
    expect(isAnswerToInitial(reply(0xc0, 0x6b3343cf, scid), scid)).toBe(false);
    expect(isAnswerToInitial(reply(0xc0, 1, Buffer.from('ffffffffffffffff', 'hex')), scid)).toBe(false);
    expect(isAnswerToInitial(reply(0xc0, 1, Buffer.from('01020304', 'hex')), scid)).toBe(false);
    expect(isAnswerToInitial(Buffer.alloc(3), scid)).toBe(false);
    expect(isAnswerToInitial(Buffer.alloc(0), scid)).toBe(false);
  });
});
