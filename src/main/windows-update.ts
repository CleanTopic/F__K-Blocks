import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { powerShellArgs } from './vpn-killswitch';
import { powerShellExe } from './windows-paths';
import { isNewerVersion, parseLatestRelease, RELEASES_API_URL, UPDATE_MAX_RESPONSE_CHARS } from '../shared/updates';

const assetPrefix = RELEASES_API_URL.replace(/latest$/, 'assets/');
const maxBytes = 512 * 1024 * 1024;

// Only on explicit opt-in. Avoid PATH lookup, repository hooks, shells and interactive login.
async function githubLogin(): Promise<string | undefined> {
  if (process.platform !== 'win32' || !process.env.ProgramFiles) return;
  const helper = path.join(process.env.ProgramFiles, 'Git', 'mingw64', 'bin', 'git-credential-manager.exe');
  return new Promise((resolve) => {
    const child = execFile(
      helper,
      ['get'],
      {
        env: { ...process.env, GCM_INTERACTIVE: 'never', GIT_TERMINAL_PROMPT: '0' },
        cwd: path.dirname(helper),
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 16384,
      },
      (error, stdout) => resolve(error ? undefined : /^password=([^\r\n]+)$/m.exec(stdout)?.[1]),
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end('protocol=https\nhost=github.com\n\n');
  });
}

export async function fetchGitHub(
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
  useLogin: boolean,
  login = githubLogin,
) {
  if (url !== RELEASES_API_URL && !(url.startsWith(assetPrefix) && /^\d+$/.test(url.slice(assetPrefix.length))))
    throw Error('Unexpected GitHub endpoint');
  const token = useLogin ? await login() : undefined;
  const headers = { ...init.headers };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(url, { headers, signal: init.signal, redirect: 'manual' });
  if (url === RELEASES_API_URL || response.status !== 302) return response;
  const target = new URL(response.headers.get('location') ?? '');
  if (target.origin !== 'https://release-assets.githubusercontent.com' || target.username || target.password)
    throw Error('Unexpected asset redirect');
  // Never send the GitHub token to the storage host.
  return fetch(target, { signal: init.signal, redirect: 'error' });
}

export function windowsAsset(payload: unknown, announced: string, current: string) {
  const release = parseLatestRelease(payload);
  const data = payload as { assets?: Record<string, unknown>[] };
  if (!release || release.version !== announced || !isNewerVersion(announced, current) || !Array.isArray(data.assets))
    throw Error('Unexpected release');
  const folder = 'F__K Blocks-' + announced + '-win-x64';
  const file = 'F__K-Blocks-v' + announced + '-win-x64.zip';
  const asset = data.assets.find((item) => item?.name === file);
  if (
    !asset ||
    typeof asset.id !== 'number' ||
    !Number.isSafeInteger(asset.id) ||
    asset.id < 1 ||
    typeof asset.digest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
    typeof asset.size !== 'number' ||
    !Number.isSafeInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > maxBytes
  )
    throw Error('Missing release asset or SHA-256');
  return { folder, url: assetPrefix + asset.id, sha: asset.digest.slice(7), size: asset.size };
}

export async function downloadVerified(response: Response, archive: string, asset: { size: number; sha: string }) {
  if (!response.ok || !response.body) throw Error('Missing ZIP');
  const hash = createHash('sha256');
  let bytes = 0;
  await pipeline(
    response.body,
    async function* (source) {
      for await (const part of source) {
        bytes += part.byteLength;
        if (bytes > asset.size) throw Error('Oversize ZIP');
        hash.update(part);
        yield part;
      }
    },
    createWriteStream(archive, { flags: 'wx' }),
  );
  if (bytes !== asset.size || hash.digest('hex') !== asset.sha) throw Error('ZIP integrity check failed');
}

// Portable releases are independent folders. Never replace or delete the running installation.
/** Throws unless `folder` holds exactly the announced version of this application. */
async function checkPackage(folder: string, announced: string): Promise<void> {
  const pkg = JSON.parse((await readFile(path.join(folder, 'resources', 'app', 'package.json'), 'utf8')).trim());
  if (pkg.version !== announced || pkg.name !== 'f-k-blocks') throw Error('Unexpected package');
  await access(path.join(folder, 'F__K Blocks.exe'));
}

/**
 * Moves the verified package to its final folder. A folder left there by an interrupted update is reused when it
 * holds the announced version and replaced otherwise; `rename` alone would fail on it every time.
 */
export async function placePackage(extracted: string, destination: string, announced: string): Promise<void> {
  try {
    await rename(extracted, destination);
    return;
  } catch (error) {
    if (
      !(await access(destination).then(
        () => true,
        () => false,
      ))
    )
      throw error;
  }
  if (
    await checkPackage(destination, announced).then(
      () => true,
      () => false,
    )
  )
    return;
  await rm(destination, { recursive: true, force: true });
  await rename(extracted, destination);
}

export async function prepareUpdate(executable: string, announced: string, current: string, useLogin: boolean) {
  const metadata = await fetchGitHub(
    RELEASES_API_URL,
    { signal: AbortSignal.timeout(15000), headers: { Accept: 'application/vnd.github+json' } },
    useLogin,
  );
  if (!metadata.ok) throw Error('Cannot read release');
  const json = await metadata.text();
  if (json.length > UPDATE_MAX_RESPONSE_CHARS) throw Error('Oversize release');
  const asset = windowsAsset(JSON.parse(json), announced, current);
  const parent = path.dirname(path.dirname(executable));
  const temp = await mkdtemp(path.join(parent, '.fkb-update-'));
  try {
    const archive = path.join(temp, 'release.zip');
    const zip = await fetchGitHub(
      asset.url,
      { signal: AbortSignal.timeout(600000), headers: { Accept: 'application/octet-stream' } },
      useLogin,
    );
    await downloadVerified(zip, archive, asset);
    await promisify(execFile)(
      powerShellExe(),
      powerShellArgs(
        '$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:FKB_ARCHIVE,$env:FKB_DEST)',
      ),
      {
        env: { ...process.env, FKB_ARCHIVE: archive, FKB_DEST: temp },
        windowsHide: true,
        timeout: 180000,
      },
    );
    const extracted = path.join(temp, asset.folder);
    await checkPackage(extracted, announced);
    const destination = path.join(parent, asset.folder);
    await placePackage(extracted, destination, announced);
    return path.join(destination, 'F__K Blocks.exe');
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
  }
}
