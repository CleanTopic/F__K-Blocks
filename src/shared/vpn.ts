/**
 * VPN settings: validation of the program lists and of the stored VPN preferences.
 * Pure module (no Node/Electron imports); the main process is the only authority that persists it.
 */
import type { AppRule, VpnRoutingMode, VpnSettings } from './contracts';

export const isChatGptPackage = (file: string): boolean =>
  /[\\/]WindowsApps[\\/]OpenAI\.Codex_[^\\/]+[\\/]app[\\/]ChatGPT\.exe$/i.test(file);

// Store packages live in WindowsApps\<Name>_<Version>_<Arch>_<ResourceId>_<PublisherId>; an update changes the version.
const STORE_PATH = /^(.+\\WindowsApps\\)([^\\_]+)_([\d.]+)_([^\\_]+)_([^\\_]*)_([^\\_]+)\\(.+)$/i;

export const isStorePath = (file: string): boolean => STORE_PATH.test(file);

/**
 * Where the program of an updated Store package went: the same package (name, architecture, publisher) and the same
 * file inside it, under another version. Null when the path is not a Store path or nothing newer is known.
 */
export function movedStorePath(saved: string, known: readonly string[]): string | null {
  const old = STORE_PATH.exec(saved);
  if (!old) return null;
  let best: { path: string; version: number[] } | null = null;
  const newer = (a: number[], b: number[]) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++)
      if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
    return false;
  };
  for (const candidate of known) {
    const now = STORE_PATH.exec(candidate);
    if (!now || now[3] === old[3]) continue;
    if (![1, 2, 4, 5, 6, 7].every((i) => now[i].toLowerCase() === old[i].toLowerCase())) continue;
    const version = now[3].split('.').map(Number);
    if (!best || newer(version, best.version)) best = { path: candidate, version };
  }
  return best?.path ?? null;
}

export const MAX_VPN_APPS = 100;
export const MAX_VPN_PROFILES = 256;
export const MAX_VPN_IMPORT_BYTES = 1024 * 1024;
const MAX_APP_PATH_LENGTH = 260;

export const defaultVpnSettings = (): VpnSettings => ({
  experimental: false,
  activeProfileId: null,
  routingMode: 'all',
  selectedApps: [],
  killSwitch: true,
  strictDns: true,
  bypassApps: [],
  blockedApps: [],
  blockWithFirewall: false,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Windows forbids these in file names; control characters are never legitimate in a path.
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f*?"<>|]/;

export type AppPathResult = { ok: true; path: string } | { ok: false; message: string };

/**
 * Accepts only an absolute local Windows path to an .exe ("C:\\Games\\app.exe").
 * Slashes are normalised to backslashes. UNC paths, relative paths, `..` segments, wildcards and
 * device paths are rejected, because the value ends up in engine rules and firewall commands.
 */
export function normalizeAppPath(input: unknown): AppPathResult {
  if (typeof input !== 'string') return { ok: false, message: 'Путь к программе должен быть строкой.' };
  const raw = input.trim();
  if (!raw) return { ok: false, message: 'Укажите путь к программе.' };
  if (raw.length > MAX_APP_PATH_LENGTH) return { ok: false, message: 'Путь к программе слишком длинный.' };
  if (FORBIDDEN.test(raw)) return { ok: false, message: 'В пути к программе есть недопустимые символы.' };
  const path = raw.replace(/\//g, '\\');
  if (!/^[A-Za-z]:\\/.test(path))
    return { ok: false, message: 'Нужен полный путь на локальном диске, например C:\\Games\\app.exe.' };
  if (path.indexOf(':', 2) !== -1) return { ok: false, message: 'В пути к программе есть недопустимые символы.' };
  const segments = path.slice(3).split('\\');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..' || /[. ]$/.test(segment)))
    return { ok: false, message: 'Путь к программе содержит недопустимые элементы.' };
  if (!/\.exe$/i.test(path)) return { ok: false, message: 'Выберите исполняемый файл программы (.exe).' };
  const normalized = `${path[0].toUpperCase()}${path.slice(1)}`;
  return { ok: true, path: normalized };
}

/** Case-insensitive comparison key: Windows file names are case-insensitive. */
export const isRoutingMode = (value: unknown): value is VpnRoutingMode => value === 'all' || value === 'selected';

export const appKey = (path: string): string => path.toLowerCase();

/** The file name of a validated path, for display. */
export const appFileName = (path: string): string =>
  path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1);

/** Adds `path` to `list` unless an equal one exists; returns the new list. */
export function withApp(list: readonly string[], path: string): string[] {
  return list.some((item) => appKey(item) === appKey(path)) ? [...list] : [...list, path];
}

export function withoutApp(list: readonly string[], path: string): string[] {
  return list.filter((item) => appKey(item) !== appKey(path));
}

export function isMacBundle(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length <= 1024 &&
    /^\/(?:System\/(?:Volumes\/Preboot\/Cryptexes\/App\/System\/)?|Users\/[^/]+\/)?Applications\/(?:[^/]+\/){0,2}[^/]+\.app$/.test(
      path,
    ) &&
    !/\p{Cc}/u.test(path) &&
    !path.split('/').some((part) => part === '.' || part === '..')
  );
}

export function localMacSandbox(routes?: readonly AppRule[], fullMac = false): boolean {
  return !fullMac && !!routes?.length && !routes.some((r) => r.route === 'vless');
}

export function macAppRules(raw: unknown): AppRule[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_VPN_APPS) return null;
  const seen = new Set<string>();
  const rules: AppRule[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isMacBundle(item.path) || seen.has(appKey(item.path))) return null;
    const route = item.route;
    if (route !== 'direct' && route !== 'block' && route !== 'vless' && route !== 'cisco') return null;
    seen.add(appKey(item.path));
    rules.push({ path: item.path, route });
  }
  return rules;
}

export function parseAppList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  for (const value of raw.slice(0, MAX_VPN_APPS)) {
    const checked = normalizeAppPath(value);
    if (checked.ok && !result.some((item) => appKey(item) === appKey(checked.path))) result.push(checked.path);
  }
  return result;
}

/**
 * Reads stored (untrusted) VPN settings. Invalid pieces fall back to defaults. A program present in the block list and
 * another one stays only in the block list (denying is the safer reading). `knownProfileIds` drops a dangling
 * `activeProfileId`.
 */
export function parseVpnSettings(raw: unknown, knownProfileIds?: ReadonlySet<string>): VpnSettings {
  const result = defaultVpnSettings();
  if (!isRecord(raw)) return result;
  if (typeof raw.experimental === 'boolean') result.experimental = raw.experimental;
  if (typeof raw.blockWithFirewall === 'boolean') result.blockWithFirewall = raw.blockWithFirewall;
  if (isRoutingMode(raw.routingMode)) result.routingMode = raw.routingMode;
  if (typeof raw.killSwitch === 'boolean') result.killSwitch = raw.killSwitch;
  if (typeof raw.strictDns === 'boolean') result.strictDns = raw.strictDns;
  if (raw.macKillSwitch === true) result.macKillSwitch = true;
  const macRoutes = macAppRules(raw.macRoutes);
  if (macRoutes?.length) result.macRoutes = macRoutes;
  result.blockedApps = parseAppList(raw.blockedApps);
  const notBlocked = (path: string) => !result.blockedApps.some((item) => appKey(item) === appKey(path));
  const cisco = parseAppList(raw.ciscoApps).filter(notBlocked);
  if (cisco.length) result.ciscoApps = cisco;
  result.bypassApps = parseAppList(raw.bypassApps).filter(notBlocked);
  result.selectedApps = parseAppList(raw.selectedApps).filter(notBlocked);
  if (typeof raw.activeProfileId === 'string' && /^vpn-[a-z0-9]{6,32}$/.test(raw.activeProfileId))
    if (!knownProfileIds || knownProfileIds.has(raw.activeProfileId)) result.activeProfileId = raw.activeProfileId;
  return result;
}
