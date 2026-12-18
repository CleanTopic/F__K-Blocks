import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defaultPreferences, parsePreferences, serializePreferences, type Preferences } from '../shared/settings';

/**
 * userData/preferences.json: session state (`enabled`, `lastStrategy`) and the user's settings.
 * All writers go through one queue and always write the merged whole, so saving settings never
 * erases `lastStrategy` and vice versa. Files of older versions are migrated on read.
 */
export class PreferencesStore {
  private current: Preferences | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string) {}

  async read(): Promise<Preferences> {
    if (!this.current) this.current = await this.load();
    return structuredClone(this.current);
  }

  /** Merges `patch` into the stored preferences; resolves with the saved result. */
  update(patch: Partial<Preferences>): Promise<Preferences> {
    const run = this.queue.then(async () => {
      const next = { ...(this.current ?? (await this.load())), ...patch };
      await mkdir(path.dirname(this.file), { recursive: true });
      const temporary = `${this.file}.tmp`;
      await writeFile(temporary, serializePreferences(next), 'utf8');
      await rename(temporary, this.file);
      this.current = next;
      return structuredClone(next);
    });
    // A failed write must not poison later updates.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<Preferences> {
    try {
      return parsePreferences(JSON.parse(await readFile(this.file, 'utf8')) as unknown);
    } catch {
      return defaultPreferences();
    }
  }
}
