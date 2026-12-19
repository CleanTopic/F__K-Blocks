import { readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileAtomic } from '../engine/safe-write';
import { defaultPreferences, parsePreferences, serializePreferences, type Preferences } from '../shared/settings';

const TRANSIENT_READ_ERRORS = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE', 'EAGAIN']);

export interface PreferencesStoreOptions {
  /** Pauses between attempts to read a file that is temporarily locked. */
  readRetryDelaysMs?: readonly number[];
  readText?: (file: string) => Promise<string>;
  now?: () => number;
}

/**
 * userData/preferences.json: session state (`enabled`, `lastStrategy`) and the user's settings.
 * All writers go through one queue and always write the merged whole, so saving settings never
 * erases `lastStrategy` and vice versa. Files of older versions are migrated on read.
 *
 * Only a missing file yields defaults that may be saved. Invalid JSON is moved aside as
 * `preferences.corrupt-<timestamp>.json` first. A file that cannot be read (locked, no access) is never replaced
 * by defaults: read() answers with defaults without remembering them, update() fails until the file is readable.
 */
export class PreferencesStore {
  private current: Preferences | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly retryDelays: readonly number[];
  private readonly readText: (file: string) => Promise<string>;
  private readonly now: () => number;

  constructor(
    private readonly file: string,
    options: PreferencesStoreOptions = {},
  ) {
    this.retryDelays = options.readRetryDelaysMs ?? [50, 100, 200, 400];
    this.readText = options.readText ?? ((target) => readFile(target, 'utf8'));
    this.now = options.now ?? Date.now;
  }

  async read(): Promise<Preferences> {
    if (!this.current) {
      try {
        this.current = await this.load();
      } catch {
        return defaultPreferences(); // not cached and never saved over the unreadable file
      }
    }
    return structuredClone(this.current);
  }

  /** Merges `patch` into the stored preferences; resolves with the saved result. */
  update(patch: Partial<Preferences>): Promise<Preferences> {
    const run = this.queue.then(async () => {
      const next = { ...(this.current ?? (await this.load())), ...patch };
      await writeFileAtomic(this.file, serializePreferences(next));
      this.current = next;
      return structuredClone(next);
    });
    // A failed write must not poison later updates.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Preferences> {
    let text: string;
    for (let attempt = 0; ; attempt++) {
      try {
        text = await this.readText(this.file);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return defaultPreferences();
        if (!code || !TRANSIENT_READ_ERRORS.has(code) || attempt >= this.retryDelays.length) throw error;
        await sleep(this.retryDelays[attempt]);
      }
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      await this.setAside();
      return defaultPreferences();
    }
    return parsePreferences(parsed);
  }

  /** Keeps an unparsable file for the user instead of overwriting it. */
  private async setAside(): Promise<void> {
    const { dir, name, ext } = path.parse(this.file);
    await rename(this.file, path.join(dir, `${name}.corrupt-${this.now()}${ext}`)).catch(() => undefined);
  }
}
