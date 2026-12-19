import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VpnProfileStore, type SecretCipher } from './vpn-store';

const UUID = '3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f';
const PBK = 'Zk3tQ0wXb1v9mN7sRpL2dHfYcA8uEoJ5gT4iKxVnW_M';
const LINK = `vless://${UUID}@vpn.example.com:443?security=reality&sni=www.microsoft.com&pbk=${PBK}&sid=6ba85179&flow=xtls-rprx-vision#Home`;
const KEY = 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1eF3hJ5lM7oP9s=';
const AWG = `[Interface]
PrivateKey = ${KEY}
Address = 10.8.1.2/32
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
PublicKey = ${KEY}
AllowedIPs = 0.0.0.0/0
Endpoint = awg.example.com:51820
`;

/** Reversible fake: not real encryption, but the stored bytes differ from the plain text. */
const cipher = (available = true): SecretCipher => ({
  isAvailable: () => available,
  encrypt: (plain) => Buffer.from(plain, 'utf8').reverse(),
  decrypt: (data) => Buffer.from(data).reverse().toString('utf8'),
});

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
async function file() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vpn store '));
  dirs.push(dir);
  return path.join(dir, 'vpn', 'profiles.json');
}
let counter = 0;
const ids = () => `vpn-test${String(++counter).padStart(6, '0')}`;

describe('VpnProfileStore', () => {
  it('imports a vless link and a config, lists safe metadata only and never stores clear text', async () => {
    const target = await file();
    const store = new VpnProfileStore(target, cipher(), ids);
    const vless = await store.import(LINK);
    const awg = await store.import(AWG, 'work');
    expect(vless.ok && vless.info).toMatchObject({
      name: 'Home',
      kind: 'vless',
      endpoint: 'vpn.example.com:443',
      summary: 'Reality · xtls-rprx-vision · tcp',
    });
    expect(awg.ok && awg.info).toMatchObject({ name: 'work', kind: 'awg', endpoint: 'awg.example.com:51820' });
    const raw = await readFile(target, 'utf8');
    for (const secret of [UUID, PBK, KEY, 'vpn.example.com']) expect(raw).not.toContain(secret);
    const listed = JSON.stringify(await store.list());
    for (const secret of [UUID, PBK, KEY]) expect(listed).not.toContain(secret);
  });

  it('survives a restart and re-validates what it reads', async () => {
    const target = await file();
    await new VpnProfileStore(target, cipher(), ids).import(LINK);
    const again = new VpnProfileStore(target, cipher(), ids);
    const [info] = await again.list();
    const stored = await again.get(info.id);
    expect(stored?.kind === 'vless' && stored.vless.uuid).toBe(UUID);
  });

  it('drops entries that were tampered with or whose id is malformed', async () => {
    const target = await file();
    const store = new VpnProfileStore(target, cipher(), ids);
    await store.import(LINK);
    const parsed = JSON.parse(await readFile(target, 'utf8')) as { profiles: Array<Record<string, string>> };
    parsed.profiles.push(
      { id: '../evil', kind: 'vless', data: 'AAAA' },
      { id: 'vpn-abcdef123456', kind: 'vless', data: 'AAAA' },
    );
    await writeFile(target, JSON.stringify(parsed));
    expect(await new VpnProfileStore(target, cipher(), ids).list()).toHaveLength(1);
  });

  it('refuses to store anything without a working cipher', async () => {
    const store = new VpnProfileStore(await file(), cipher(false), ids);
    const result = await store.import(LINK);
    expect(result.ok).toBe(false);
    expect(await store.list()).toEqual([]);
  });

  it('rejects invalid, dangerous and unknown input with a message that has no secret', async () => {
    const store = new VpnProfileStore(await file(), cipher(), ids);
    for (const bad of ['hello', '', `vless://${UUID}@a.example.com`, AWG.replace('[Peer]', 'PostUp = calc\n[Peer]')]) {
      const result = await store.import(bad);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).not.toContain(KEY);
    }
    expect(await store.list()).toEqual([]);
  });

  it('removes profiles and limits their number', async () => {
    const store = new VpnProfileStore(await file(), cipher(), ids);
    const first = await store.import(LINK);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(await store.remove(first.info.id)).toBe(true);
      expect(await store.remove(first.info.id)).toBe(false);
    }
    for (let i = 0; i < 20; i++) expect((await store.import(LINK)).ok).toBe(true);
    expect((await store.import(LINK)).ok).toBe(false);
  });
});
