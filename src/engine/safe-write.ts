import { randomBytes } from 'node:crypto';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** Pauses before each further rename attempt (antivirus and indexers briefly lock freshly written files). */
export const RENAME_RETRY_DELAYS_MS: readonly number[] = [50, 100, 150, 200];
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * The app writes into %APPDATA% with administrator rights. A directory that is really a symlink or a junction
 * (lstat reports both as links) could redirect those writes anywhere, so it is refused.
 */
export async function assertPlainDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error('Каталог данных приложения является ссылкой или не каталогом; запись отменена.');
}

/**
 * Creates `directory` if needed, refuses a link in its place, then writes `content` to a randomly named temporary
 * file (exclusive create, so an existing file or link is never followed) and renames it over `file`.
 */
export async function writeFileAtomic(
  file: string,
  content: string,
  retryDelaysMs: readonly number[] = RENAME_RETRY_DELAYS_MS,
): Promise<void> {
  const directory = path.dirname(file);
  await mkdir(directory, { recursive: true });
  await assertPlainDirectory(directory);
  const temporary = path.join(directory, `${path.basename(file)}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx' });
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, file);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!code || !TRANSIENT.has(code) || attempt >= retryDelaysMs.length) throw error;
        await sleep(retryDelaysMs[attempt]);
      }
    }
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
