import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VpnProfileStore, type SecretCipher } from './vpn-store';
import { MAX_VPN_PROFILES } from '../shared/vpn';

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
    const batch = Array.from({ length: MAX_VPN_PROFILES }, (_, i) => LINK.replace(':443', ':' + (i + 1))).join('\n');
    expect(await store.import(batch)).toMatchObject({ ok: true, added: MAX_VPN_PROFILES });
    expect((await store.import(LINK)).ok).toBe(false);
  });
});
it('imports a base64url list, names countries and deduplicates normalized nodes', async () => {
  const store = new VpnProfileStore(await file(), cipher(), ids);
  const list =
    '\ufeff' +
    LINK.replace('Home', '🇩🇪 Germany') +
    '\r\n' +
    LINK.replace('vpn.example', 'fr.example').replace('Home', 'France%202') +
    '\n' +
    LINK +
    '\nvmess://ignored';
  const result = await store.import('\ufeff' + Buffer.from(list).toString('base64url'));
  expect(result).toMatchObject({ ok: true, added: 2, skipped: 2 });
  expect(await store.import(LINK)).toMatchObject({ ok: true, added: 0, skipped: 1 });
  expect((await store.list()).map((p) => p.name)).toEqual(['🇩🇪 Germany', 'France 2']);
});

it('refreshes one encrypted subscription after restart, retaining matching ids and manual nodes', async () => {
  const fileName = await file();
  const url = 'https://sub.example.net/secret123';
  const other = url + '4';
  let text = LINK + '\n' + LINK.replace('vpn.example', 'obsolete.example');
  const download = async () => ({ ok: true as const, value: { text, title: 'Provider' } });
  const store = new VpnProfileStore(fileName, cipher(), ids, download);
  await store.import(LINK);
  await store.import(url);
  await store.import(other);
  const [manual, server, , otherServer] = await store.list();
  expect(server.subscription).toBe('Provider');
  expect(server.subscriptionId).not.toBe(otherServer.subscriptionId);
  expect(await readFile(fileName, 'utf8')).not.toContain('secret123');
  expect(JSON.stringify(await store.get(server.id))).not.toContain('secret123');
  const restored = new VpnProfileStore(fileName, cipher(), ids, download);
  text = 'not a subscription';
  expect((await restored.refreshSubscription(server.id)).ok).toBe(false);
  expect(await restored.list()).toEqual(await store.list());
  text = LINK.replace('Home', 'Germany');
  expect(await restored.refreshSubscription(server.id)).toMatchObject({ ok: true, added: 1 });
  expect(await restored.list()).toHaveLength(4);
  expect(await restored.list()).toContainEqual({ ...server, name: 'Germany' });
  expect(await restored.list()).toContainEqual(otherServer);
  expect(await restored.list()).toContainEqual(manual);
  expect((await restored.import(url)).ok).toBe(true);
  expect(await restored.list()).toHaveLength(4);
});

it('prefers the first regional node over a subscription notice without reordering profiles', async () => {
  const text = [LINK.replace('Home', 'Notice'), LINK.replace(':443', ':444').replace('Home', '🇩🇪 Germany')].join('\n');
  const store = new VpnProfileStore(await file(), cipher(), ids, async () => ({
    ok: true,
    value: { text, title: 'Provider' },
  }));
  const result = await store.import('https://sub.example.net/fixture');
  const [notice, regional] = await store.list();
  expect(notice.name).toBe('Notice');
  expect(result.ok && result.info.id).toBe(regional.id);
});
