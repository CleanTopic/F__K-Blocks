/**
 * A QUIC v1 client Initial packet and the check of the server's answer: the honest "can QUIC pass" probe of
 * the automatic search. Node has no stable HTTP/3 client, and Electron's network stack does not tell whether a
 * request really used QUIC (it silently falls back to TCP), so the probe sends one real first flight over UDP
 * (RFC 9000/9001: protected Initial with a TLS 1.3 ClientHello for the target name, padded to 1200 bytes) and
 * waits for a long-header packet that answers it. A server that sees the Initial replies with its own Initial
 * (ServerHello or an error); a middlebox that drops QUIC Initials for blocked names produces silence.
 *
 * Only `node:crypto` is used. No handshake is completed, no data is exchanged.
 */
import crypto from 'node:crypto';

/** RFC 9001, section 5.2: the salt of QUIC version 1. */
const INITIAL_SALT_V1 = Buffer.from('38762cf7f55934b34d179ae6a4c80cadccbb7f0a', 'hex');
const QUIC_V1 = 0x00000001;
const DATAGRAM_SIZE = 1200;
const CONNECTION_ID_LENGTH = 8;
const PN_LENGTH = 4;
const TAG_LENGTH = 16;

const hkdfExtract = (salt: Buffer, ikm: Buffer): Buffer => crypto.createHmac('sha256', salt).update(ikm).digest();

/** TLS 1.3 HKDF-Expand-Label with an empty context. */
function hkdfExpandLabel(secret: Buffer, label: string, length: number): Buffer {
  const full = Buffer.from(`tls13 ${label}`);
  const info = Buffer.concat([Buffer.from([length >> 8, length & 0xff, full.length]), full, Buffer.from([0])]);
  const blocks: Buffer[] = [];
  let previous: Buffer = Buffer.alloc(0);
  for (let counter = 1; Buffer.concat(blocks).length < length; counter++) {
    previous = crypto
      .createHmac('sha256', secret)
      .update(Buffer.concat([previous, info, Buffer.from([counter])]))
      .digest();
    blocks.push(previous);
  }
  return Buffer.concat(blocks).subarray(0, length);
}

/** Packet protection keys of the client's Initial for a destination connection id. */
export function clientInitialKeys(dcid: Buffer): { key: Buffer; iv: Buffer; hp: Buffer } {
  const secret = hkdfExpandLabel(hkdfExtract(INITIAL_SALT_V1, dcid), 'client in', 32);
  return {
    key: hkdfExpandLabel(secret, 'quic key', 16),
    iv: hkdfExpandLabel(secret, 'quic iv', 12),
    hp: hkdfExpandLabel(secret, 'quic hp', 16),
  };
}

const u16 = (value: number): Buffer => Buffer.from([value >> 8, value & 0xff]);
const varint2 = (value: number): Buffer => Buffer.from([0x40 | (value >> 8), value & 0xff]);
const extension = (type: number, data: Buffer): Buffer => Buffer.concat([u16(type), u16(data.length), data]);
const transportParameter = (id: number, value: Buffer): Buffer =>
  Buffer.concat([Buffer.from([id, value.length]), value]);

/** TLS 1.3 ClientHello for QUIC (ALPN h3, x25519 key share, QUIC transport parameters). */
function clientHello(host: string, scid: Buffer, random: (size: number) => Buffer): Buffer {
  const publicKey = crypto
    .generateKeyPairSync('x25519')
    .publicKey.export({ type: 'spki', format: 'der' })
    .subarray(-32);
  const name = Buffer.from(host, 'ascii');
  const extensions = Buffer.concat([
    extension(0, Buffer.concat([u16(name.length + 3), Buffer.from([0]), u16(name.length), name])), // server_name
    extension(10, Buffer.concat([u16(4), u16(0x001d), u16(0x0017)])), // supported_groups
    extension(13, Buffer.concat([u16(8), u16(0x0403), u16(0x0804), u16(0x0401), u16(0x0503)])), // signature_algorithms
    extension(16, Buffer.concat([u16(3), Buffer.from([2]), Buffer.from('h3')])), // ALPN
    extension(43, Buffer.from([2, 3, 4])), // supported_versions: TLS 1.3
    extension(51, Buffer.concat([u16(36), u16(0x001d), u16(32), publicKey])), // key_share
    extension(
      0x39, // quic_transport_parameters
      Buffer.concat([
        transportParameter(0x0f, scid), // initial_source_connection_id
        transportParameter(0x01, Buffer.from([0x67, 0x10])), // max_idle_timeout 30 s
        transportParameter(0x04, Buffer.from([0x80, 0x10, 0x00, 0x00])), // initial_max_data
        transportParameter(0x05, Buffer.from([0x80, 0x01, 0x00, 0x00])),
        transportParameter(0x06, Buffer.from([0x80, 0x01, 0x00, 0x00])),
        transportParameter(0x07, Buffer.from([0x80, 0x01, 0x00, 0x00])),
        transportParameter(0x08, Buffer.from([0x40, 0x64])), // initial_max_streams_bidi
        transportParameter(0x09, Buffer.from([0x40, 0x64])), // initial_max_streams_uni
      ]),
    ),
  ]);
  const body = Buffer.concat([
    u16(0x0303),
    random(32),
    Buffer.from([0]),
    u16(6),
    u16(0x1301),
    u16(0x1302),
    u16(0x1303),
    Buffer.from([1, 0]),
    u16(extensions.length),
    extensions,
  ]);
  return Buffer.concat([Buffer.from([1, 0, body.length >> 8, body.length & 0xff]), body]);
}

export interface QuicInitial {
  packet: Buffer;
  /** The id the server must echo as the destination connection id of its answer. */
  scid: Buffer;
  dcid: Buffer;
}

/** A protected, padded (1200 bytes) client Initial for `host`. `random` is injectable for tests. */
export function buildClientInitial(
  host: string,
  random: (size: number) => Buffer = (size) => crypto.randomBytes(size),
): QuicInitial {
  if (!/^[a-z0-9.-]{1,253}$/.test(host)) throw new TypeError('invalid host name');
  const dcid = random(CONNECTION_ID_LENGTH);
  const scid = random(CONNECTION_ID_LENGTH);
  const { key, iv, hp } = clientInitialKeys(dcid);
  const hello = clientHello(host, scid, random);
  const cryptoFrame = Buffer.concat([Buffer.from([0x06, 0x00]), varint2(hello.length), hello]);
  const headerLength = 1 + 4 + 1 + dcid.length + 1 + scid.length + 1 + 2 + PN_LENGTH;
  const payload = Buffer.concat([
    cryptoFrame,
    Buffer.alloc(Math.max(0, DATAGRAM_SIZE - headerLength - TAG_LENGTH - cryptoFrame.length)),
  ]);
  const header = Buffer.concat([
    Buffer.from([0xc0 | (PN_LENGTH - 1), 0, 0, 0, 1, dcid.length]),
    dcid,
    Buffer.from([scid.length]),
    scid,
    Buffer.from([0]), // token length
    varint2(PN_LENGTH + payload.length + TAG_LENGTH),
    Buffer.alloc(PN_LENGTH), // packet number 0
  ]);
  const cipher = crypto.createCipheriv('aes-128-gcm', key, iv); // packet number 0: the nonce is the iv itself
  cipher.setAAD(header);
  const protectedPayload = Buffer.concat([cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
  // Header protection: the sample starts 4 bytes after the start of the packet number field.
  const sample = protectedPayload.subarray(4 - PN_LENGTH, 4 - PN_LENGTH + 16);
  const ecb = crypto.createCipheriv('aes-128-ecb', hp, null);
  ecb.setAutoPadding(false);
  const mask = Buffer.concat([ecb.update(sample), ecb.final()]);
  const packet = Buffer.concat([header, protectedPayload]);
  packet[0] ^= mask[0] & 0x0f;
  for (let index = 0; index < PN_LENGTH; index++) packet[header.length - PN_LENGTH + index] ^= mask[1 + index];
  return { packet, scid, dcid };
}

/**
 * True when `message` is a long-header QUIC packet addressed to our connection id: an Initial of version 1 from
 * the server or a Version Negotiation packet. Anything else (a stray datagram, a packet for another id) is not
 * an answer to our Initial.
 */
export function isAnswerToInitial(message: Buffer, scid: Buffer): boolean {
  if (message.length < 7 || (message[0] & 0x80) === 0) return false;
  const version = message.readUInt32BE(1);
  if (version !== QUIC_V1 && version !== 0) return false;
  const length = message[5];
  return length === scid.length && message.subarray(6, 6 + length).equals(scid);
}
