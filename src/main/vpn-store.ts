import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MAX_VPN_PROFILES } from '../shared/vpn';
import type { VpnProfileInfo, VpnProfileKind } from '../shared/contracts';
import { parseAwgConfig, serializeAwgConfig, describeAwg, type AwgProfile } from '../vpn/awg';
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

export type ImportResult = { ok: true; info: VpnProfileInfo } | { ok: false; message: string };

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
  ) {}

  async list(): Promise<VpnProfileInfo[]> {
    const profiles = await this.profiles();
    return profiles.map((profile) => profile.info);
  }

  async get(id: string): Promise<StoredProfile | null> {
    return (await this.profiles()).find((profile) => profile.info.id === id) ?? null;
  }

  /** Parses `text` (a vless:// link or an AmneziaWG config), then stores it encrypted. */
  async import(text: string, nameHint?: string): Promise<ImportResult> {
    if (!this.cipher.isAvailable()) {
      return { ok: false, message: 'Безопасное хранилище системы недоступно: профиль нельзя сохранить.' };
    }
    const trimmed = typeof text === 'string' ? text.trim() : '';
    let kind: VpnProfileKind;
    let source: string;
    if (/^vless:\/\//i.test(trimmed)) {
      const parsed = parseVlessLink(trimmed);
      if (!parsed.ok) return { ok: false, message: parsed.message };
      kind = 'vless';
      source = trimmed;
    } else if (/\[Interface\]/i.test(trimmed)) {
      const parsed = parseAwgConfig(trimmed, nameHint);
      if (!parsed.ok) return { ok: false, message: parsed.message };
      kind = 'awg';
      // Store the regenerated text with the name kept as a comment, never the raw input.
      source = `# Name = ${parsed.value.name}\r\n${serializeAwgConfig(parsed.value)}`;
    } else {
      return { ok: false, message: 'Не похоже ни на ссылку vless://, ни на конфигурацию AmneziaWG.' };
    }
    return this.mutate(async (entries) => {
      if (entries.length >= MAX_VPN_PROFILES)
        return { ok: false as const, message: `Можно сохранить не больше ${MAX_VPN_PROFILES} профилей.` };
      let id = this.idFactory();
      while (entries.some((entry) => entry.id === id)) id = this.idFactory();
      entries.push({ id, kind, data: this.cipher.encrypt(source).toString('base64') });
      const stored = this.decode({ id, kind, data: entries[entries.length - 1].data });
      return stored
        ? { ok: true as const, info: stored.info }
        : { ok: false as const, message: 'Профиль не сохранён.' };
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

  private async profiles(): Promise<StoredProfile[]> {
    const entries = await this.load();
    return entries.map((entry) => this.decode(entry)).filter((profile): profile is StoredProfile => profile !== null);
  }

  private decode(entry: Entry): StoredProfile | null {
    try {
      const source = this.cipher.decrypt(Buffer.from(entry.data, 'base64'));
      if (entry.kind === 'vless') {
        const parsed = parseVlessLink(source);
        if (!parsed.ok) return null;
        const v = parsed.value;
        const info: VpnProfileInfo = {
          id: entry.id,
          name: v.name,
          kind: 'vless',
          endpoint: formatEndpoint(v.host, v.port),
          summary: describeVless(v),
        };
        return { kind: 'vless', info, vless: v, source };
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
