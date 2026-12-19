import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

/**
 * The portable folder is writable by the user while the engines in it run with administrator rights. Before every
 * spawn the files are hashed and compared with sums embedded in the application code at build time
 * (integrity.generated.ts, produced by scripts/gen-integrity.cjs), never with a file kept next to the binaries.
 * A small window between hashing and the process start remains; installing into a folder that only administrators
 * can write (Program Files) closes it.
 */
export class IntegrityError extends Error {
  constructor(file: string, reason: 'missing' | 'mismatch' | 'outside' | 'unpinned') {
    const detail = {
      missing: 'файл не найден',
      mismatch: 'содержимое не совпадает с эталоном',
      outside: 'файл находится вне комплекта',
      unpinned: 'для файла нет эталонной контрольной суммы',
    }[reason];
    super(
      `Файл движка «${file}» не прошёл проверку целостности (${detail}). Установите приложение заново, лучше в Program Files, и запустите снова.`,
    );
    this.name = 'IntegrityError';
  }
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.once('error', reject);
    stream.once('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Hashes every pinned file below `directory` (each resolved with realpath and required to stay inside it) and
 * throws IntegrityError on the first problem. `required` names files that must be among the pins.
 */
export async function verifyPinnedFiles(
  directory: string,
  pins: Readonly<Record<string, string>>,
  required: readonly string[] = [],
): Promise<void> {
  const root = await realpath(directory).catch(() => {
    throw new IntegrityError(path.basename(directory), 'missing');
  });
  for (const name of required) if (!Object.hasOwn(pins, name)) throw new IntegrityError(name, 'unpinned');
  for (const [name, expected] of Object.entries(pins)) {
    const resolved = await realpath(path.join(root, name)).catch(() => null);
    if (!resolved) throw new IntegrityError(name, 'missing');
    if (path.relative(root, resolved).startsWith('..') || path.isAbsolute(path.relative(root, resolved)))
      throw new IntegrityError(name, 'outside');
    if (!(await lstat(resolved)).isFile()) throw new IntegrityError(name, 'outside');
    if ((await sha256File(resolved)) !== expected) throw new IntegrityError(name, 'mismatch');
  }
}
