import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeDomain } from '../shared/domains';
import type { ServicePlan } from '../shared/service-plan';

/** Absolute paths of the generated hostlist files handed to winws2 (`--hostlist`, `--hostlist-exclude`). */
export interface HostlistFiles {
  /** Domains for TLS profiles. */
  tls: string;
  /** Domains for QUIC profiles. */
  quic: string;
  /** Domains that are never bypassed; null when the user has no exclusions. */
  exclude: string | null;
}

export const HOSTLIST_FILE_NAMES = {
  tls: 'include-tls.txt',
  quic: 'include-quic.txt',
  exclude: 'exclude.txt',
} as const;

/**
 * One domain per line, LF endings, no comments (the engine documents "one host per line").
 * Every entry is re-validated: nothing but a strictly normalised domain can reach a file.
 */
export function hostlistContent(domains: readonly string[]): string {
  const lines = domains.map((domain) => {
    const result = normalizeDomain(domain);
    if (!result.ok || result.domain !== domain) throw new Error('Недопустимый домен в списке обхода.');
    return result.domain;
  });
  return lines.length ? `${lines.join('\n')}\n` : '';
}

async function writeAtomic(file: string, content: string): Promise<void> {
  const temporary = `${file}.tmp`;
  await writeFile(temporary, content, 'utf8');
  await rename(temporary, file);
}

/** Writes the three lists into `directory` (created if needed) and returns their absolute paths. */
export async function writeHostlists(
  directory: string,
  plan: Pick<ServicePlan, 'tlsDomains' | 'quicDomains' | 'excludeDomains'>,
): Promise<HostlistFiles> {
  if (!path.isAbsolute(directory)) throw new TypeError('Каталог списков должен быть абсолютным путём.');
  const dir = path.resolve(directory);
  if (!plan.tlsDomains.length || !plan.quicDomains.length) throw new Error('Список доменов для обхода пуст.');
  // Build all contents first so an invalid entry fails before any file is touched.
  const tls = hostlistContent(plan.tlsDomains);
  const quic = hostlistContent(plan.quicDomains);
  const exclude = hostlistContent(plan.excludeDomains);
  await mkdir(dir, { recursive: true });
  const files: HostlistFiles = {
    tls: path.join(dir, HOSTLIST_FILE_NAMES.tls),
    quic: path.join(dir, HOSTLIST_FILE_NAMES.quic),
    exclude: exclude ? path.join(dir, HOSTLIST_FILE_NAMES.exclude) : null,
  };
  await writeAtomic(files.tls, tls);
  await writeAtomic(files.quic, quic);
  if (files.exclude) await writeAtomic(files.exclude, exclude);
  else await rm(path.join(dir, HOSTLIST_FILE_NAMES.exclude), { force: true });
  return files;
}
