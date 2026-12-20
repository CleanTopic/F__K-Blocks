import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MAX_VPN_PROFILES } from '../shared/vpn';
import type { VpnProfileInfo, VpnProfileKind } from '../shared/contracts';
import { parseAwgConfig, serializeAwgConfig, describeAwg, type AwgProfile } from '../vpn/awg';
import { downloadSubscription, parseSubscription, subscriptionTitle } from './vpn-subscription';
import { formatEndpoint } from '../vpn/common';
import { describeVless, parseVlessLink, type VlessProfile } from '../vpn/vless';

/** Encrypts secrets at rest (Electron `safeStorage`; DPAPI on Windows). Injected so tests need no Electron. */
export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

export type StoredProfile =
  | { kind: 'vless'; info: VpnProfileInfo; vless: VlessProfile; source: string }
  | { kind: 'awg'; info: VpnProfileInfo; awg: AwgProfile; source: string };

interface Entry {
  id: string;
  kind: VpnProfileKind;
  /** The validated source text (vless link or generated AmneziaWG .conf), encrypted. */
  data: string;
}

interface Subscription {
  id: string;
  url: string;
  title: string;
}
type Decoded = StoredProfile & { subscription?: Subscription };
const identity = (profile: VlessProfile) => JSON.stringify({ ...profile, name: undefined });
export type ImportResult =
  { ok: true; info: VpnProfileInfo; added?: number; skipped?: number } | { ok: false; message: string };

const ID_PATTERN = /^vpn-[a-z0-9]{6,32}$/;
const randomId = (): string => `vpn-${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

/**
 * userData/vpn/profiles.json: the imported profiles. The file holds only encrypted blobs; names and
 * endpoints shown in the UI are re-derived by parsing the decrypted text, so the file cannot smuggle in
 * unvalidated data. Without an available cipher nothing is stored (secrets are never written in clear text).
 */
export class VpnProfileStore {
  private entries: Entry[] | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly cipher: SecretCipher,
    private readonly idFactory: () => string = randomId,
    private readonly download = downloadSubscription,
  ) {}

  async list(): Promise<VpnProfileInfo[]> {
    const profiles = await this.profiles();
    return profiles.map((profile) => profile.info);
  }

  async get(id: string): Promise<StoredProfile | null> {
    const profile = (await this.profiles()).find((profile) => profile.info.id === id);
    if (!profile) return null;
    // The engine needs only the validated node, never the subscription URL.
    delete profile.subscription;
    return profile;
  }

  /** Validates each node and commits a whole import or refresh in one encrypted write. */
  async import(text: string, nameHint?: string): Promise<ImportResult> {
    if (!this.cipher.isAvailable()) {
      return { ok: false, message: 'Безопасное хранилище системы недоступно: профиль нельзя сохранить.' };
    }
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (/^https:\/\//i.test(trimmed)) return this.importSubscription(trimmed);
    if (!/\[Interface\]/i.test(trimmed) || /^vless:\/\//i.test(trimmed)) return this.importLinks(trimmed);
    const parsed = parseAwgConfig(trimmed, nameHint);
    if (!parsed.ok) return parsed;
    const source = `# Name = ${parsed.value.name}\r\n${serializeAwgConfig(parsed.value)}`;
    return this.append([{ source, kind: 'awg' }]);
  }

  async refreshSubscription(profileId: string): Promise<ImportResult> {
    const profile = (await this.profiles()).find((p) => p.info.id === profileId);
    if (!profile?.subscription) return { ok: false, message: 'Подписка не найдена.' };
    return this.importSubscription(profile.subscription.url);
  }

  private async importSubscription(url: string): Promise<ImportResult> {
    const result = await this.download(url);
    if (!result.ok) return result;
    return this.importLinks(result.value.text, { url, title: result.value.title });
  }

  private async importLinks(text: string, remote?: Pick<Subscription, 'url' | 'title'>): Promise<ImportResult> {
    const parsed = parseSubscription(text);
    if (!parsed.ok) return parsed;
    return this.append(
      parsed.value.links.map((link) => ({ ...link, kind: 'vless' })),
      remote,
      parsed.value.skipped,
    );
  }

  private async append(
    items: ({ source: string; kind: 'awg' } | { source: string; kind: 'vless'; profile: VlessProfile })[],
    remote?: Pick<Subscription, 'url' | 'title'>,
    skipped = 0,
  ): Promise<ImportResult> {
    return this.mutate(async (entries) => {
      const existing = (await this.profiles()).filter((p) => p.subscription?.url === remote?.url);
      const subscription = remote
        ? { ...remote, id: existing[0]?.subscription?.id ?? globalThis.crypto.randomUUID() }
        : undefined;
      const previous = new Map(
        existing.flatMap((p) => (p.kind === 'vless' ? [[identity(p.vless), p.info] as const] : [])),
      );
      const seen = new Set<string>();
      const added: Entry[] = [];
      let first: VpnProfileInfo | undefined;
      let firstRegion: VpnProfileInfo | undefined;
      let duplicate: VpnProfileInfo | undefined;
      const replacing = new Set(remote ? existing.map((p) => p.info.id) : []);
      for (const item of items) {
        let id: string | undefined;
        if (item.kind === 'vless') {
          const key = identity(item.profile);
          const old = previous.get(key);
          if (seen.has(key) || (!remote && old)) {
            duplicate ??= old;
            skipped++;
            continue;
          }
          seen.add(key);
          if (remote) {
            id =
              old?.id ??
              existing.find(
                (p) =>
                  p.kind === 'vless' &&
                  p.info.name === item.profile.name &&
                  p.vless.host === item.profile.host &&
                  p.vless.port === item.profile.port &&
                  !added.some((e) => e.id === p.info.id),
              )?.info.id;
          }
        }
        if (entries.length - replacing.size + added.length >= MAX_VPN_PROFILES)
          return { ok: false as const, message: `Можно сохранить не больше ${MAX_VPN_PROFILES} профилей.` };
        if (!id || added.some((e) => e.id === id)) {
          do {
            id = this.idFactory();
          } while (entries.some((e) => e.id === id) || added.some((e) => e.id === id));
        }
        const plain = subscription ? JSON.stringify({ source: item.source, subscription }) : item.source;
        const entry = { id, kind: item.kind, data: this.cipher.encrypt(plain).toString('base64') };
        const stored = this.decode(entry);
        if (!stored) return { ok: false as const, message: 'Профиль не сохранён.' };
        first ??= stored.info;
        // Some providers prepend an informational node before the actual regional servers.
        if (remote && /[🇦-🇿]{2}/u.test(stored.info.name)) firstRegion ??= stored.info;
        added.push(entry);
      }
      const info = firstRegion ?? first ?? duplicate;
      if (!info) return { ok: false as const, message: 'Не найдено подходящих профилей.' };
      for (let i = entries.length - 1; i >= 0; i--) if (replacing.has(entries[i].id)) entries.splice(i, 1);
      entries.push(...added);
      return { ok: true as const, info, added: added.length, skipped };
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.mutate(async (entries) => {
      const index = entries.findIndex((entry) => entry.id === id);
      if (index === -1) return false;
      entries.splice(index, 1);
      return true;
    });
  }

  private async profiles(): Promise<Decoded[]> {
    const entries = await this.load();
    return entries.map((entry) => this.decode(entry)).filter((profile): profile is Decoded => profile !== null);
  }

  private decode(entry: Entry): Decoded | null {
    try {
      let source = this.cipher.decrypt(Buffer.from(entry.data, 'base64'));
      if (entry.kind === 'vless') {
        let subscription: Subscription | undefined;
        if (source.startsWith('{')) {
          const payload = JSON.parse(source);
          const meta = payload.subscription;
          if (
            typeof meta?.url !== 'string' ||
            !/^https:\/\//i.test(meta.url) ||
            typeof meta.title !== 'string' ||
            typeof meta.id !== 'string' ||
            !/^[a-f0-9-]{36}$/.test(meta.id)
          )
            return null;
          subscription = { url: meta.url, id: meta.id, title: subscriptionTitle(meta.url, meta.title) };
          source = payload.source;
        }
        const parsed = parseVlessLink(source);
        if (!parsed.ok) return null;
        const v = parsed.value;
        const endpoint = formatEndpoint(v.host, v.port);
        if (subscription) v.name = subscriptionTitle(subscription.url, v.name, endpoint);
        const info: VpnProfileInfo = {
          id: entry.id,
          name: v.name,
          kind: 'vless',
          endpoint,
          summary: describeVless(v),
          ...(subscription ? { subscription: subscription.title, subscriptionId: subscription.id } : {}),
        };
        return { kind: 'vless', info, vless: v, source, subscription };
      }
      const parsed = parseAwgConfig(source);
      if (!parsed.ok) return null;
      const a = parsed.value;
      const info: VpnProfileInfo = {
        id: entry.id,
        name: a.name,
        kind: 'awg',
        endpoint: formatEndpoint(a.host, a.port),
        summary: describeAwg(a),
      };
      return { kind: 'awg', info, awg: a, source };
    } catch {
      return null;
    }
  }

  private async load(): Promise<Entry[]> {
    if (this.entries) return this.entries;
    let entries: Entry[];
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as unknown;
      const list =
        typeof raw === 'object' && raw !== null && Array.isArray((raw as { profiles?: unknown }).profiles)
          ? ((raw as { profiles: unknown[] }).profiles as unknown[])
          : [];
      entries = list
        .filter(
          (item): item is Entry =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as Entry).id === 'string' &&
            ID_PATTERN.test((item as Entry).id) &&
            ((item as Entry).kind === 'vless' || (item as Entry).kind === 'awg') &&
            typeof (item as Entry).data === 'string',
        )
        .slice(0, MAX_VPN_PROFILES);
    } catch {
      entries = [];
    }
    this.entries = entries;
    return entries;
  }

  private mutate<T>(change: (entries: Entry[]) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const entries = [...(await this.load())];
      const result = await change(entries);
      await mkdir(path.dirname(this.file), { recursive: true });
      const temporary = `${this.file}.tmp`;
      await writeFile(temporary, JSON.stringify({ version: 1, profiles: entries }), { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, this.file);
      this.entries = entries;
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
