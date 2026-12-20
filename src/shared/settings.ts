/**
 * User settings: validation, defaults and migration of the stored preferences.
 * Pure module (no Node/Electron imports); the main process is the only authority that persists it.
 */
import {
  BUILTIN_SERVICES,
  MAX_CUSTOM_SERVICES,
  MAX_DOMAINS_PER_SERVICE,
  MAX_EXCLUSIONS,
  MAX_SERVICE_NAME_LENGTH,
  PROBE_TARGETS,
} from './config';
import { resolveStoredStrategy } from '../engine/blockcheck/composite';
import type {
  BuiltinServiceId,
  CustomService,
  GeneratedStrategy,
  ReleaseInfo,
  SettingsIssue,
  UserSettings,
  VpnSettings,
} from './contracts';
import { isSameOrSubdomain, normalizeDomain, normalizeProbeUrl } from './domains';
import { normalizeRelease, parseVersion } from './updates';
import { defaultVpnSettings, parseAppList, parseVpnSettings } from './vpn';

export const PREFERENCES_VERSION = 5;

/** Bookkeeping of the update check; not editable by the user and never sent to the renderer as is. */
export interface UpdatePreferences {
  /** Epoch milliseconds of the last answer received from GitHub; null when never checked. */
  lastCheckedAt: number | null;
  /** Version the user chose to hide ("1.2.3"); a newer one is announced again. */
  dismissedVersion: string | null;
  /** The newest release seen, kept so that a restart within the throttle period still shows it. */
  latest: ReleaseInfo | null;
}

/** Everything stored in userData/preferences.json. */
export interface Preferences {
  enabled: boolean;
  lastStrategy: string | null;
  /** The strategy of the automatic search (v4); null when none was found or it was reset. */
  generatedStrategy: GeneratedStrategy | null;
  settings: UserSettings;
  updates: UpdatePreferences;
  /** Experimental VPN (v5); older files get the defaults (switched off, no programs). */
  vpn: VpnSettings;
}

export const defaultUpdatePreferences = (): UpdatePreferences => ({
  lastCheckedAt: null,
  dismissedVersion: null,
  latest: null,
});

export const defaultSettings = (): UserSettings => ({
  builtin: { discord: true, youtube: true },
  services: [],
  exclusions: [],
  checkUpdates: true,
  autoSearch: 'fast',
});

export const defaultPreferences = (): Preferences => ({
  enabled: true,
  lastStrategy: null,
  generatedStrategy: null,
  settings: defaultSettings(),
  updates: defaultUpdatePreferences(),
  vpn: defaultVpnSettings(),
});

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const STRATEGY_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type IdFactory = () => string;
const randomId: IdFactory = () => `svc-${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Trims, collapses inner whitespace; returns a message when the name is unusable. */
export function normalizeServiceName(input: unknown): { ok: true; name: string } | { ok: false; message: string } {
  if (typeof input !== 'string') return { ok: false, message: 'Название должно быть строкой.' };
  const name = input.replace(/\s+/gu, ' ').trim();
  if (!name) return { ok: false, message: 'Укажите название сервиса.' };
  if (name.length > MAX_SERVICE_NAME_LENGTH)
    return { ok: false, message: `Название длиннее ${MAX_SERVICE_NAME_LENGTH} символов.` };
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(name)) return { ok: false, message: 'В названии есть недопустимые символы.' };
  return { ok: true, name };
}

/** Decisive probe hostnames of built-in services (what a conflicting exclusion would break). */
const builtinDecisiveHosts = (id: BuiltinServiceId): string[] =>
  PROBE_TARGETS.filter((target) => target.serviceId === id && target.decisive).map((target) => target.hostname);

/**
 * Validates and normalises untrusted settings.
 *
 * Always returns a usable `settings` object in which invalid pieces are dropped; `issues` lists
 * everything that was wrong. Interactive updates are rejected when `issues` is not empty, loading
 * from disk uses the sanitised result and ignores the issues.
 */
export function validateSettings(
  input: unknown,
  idFactory: IdFactory = randomId,
): { settings: UserSettings; issues: SettingsIssue[] } {
  const issues: SettingsIssue[] = [];
  const issue = (path: string, message: string) => issues.push({ path, message });
  const settings = defaultSettings();
  if (!isRecord(input)) {
    issue('', 'Некорректный формат настроек.');
    return { settings, issues };
  }

  // Built-in services: only the two known switches are read.
  const builtin = input.builtin;
  if (builtin !== undefined && !isRecord(builtin)) issue('builtin', 'Некорректный формат встроенных сервисов.');
  else if (isRecord(builtin)) {
    for (const { id } of BUILTIN_SERVICES) {
      const value = builtin[id];
      if (typeof value === 'boolean') settings.builtin[id] = value;
      else if (value !== undefined) issue(`builtin.${id}`, 'Значение должно быть «включено» или «выключено».');
    }
  }

  // Custom services.
  const rawServices = input.services;
  if (rawServices !== undefined && !Array.isArray(rawServices))
    issue('services', 'Список сервисов имеет неверный формат.');
  const serviceList = Array.isArray(rawServices) ? rawServices : [];
  if (serviceList.length > MAX_CUSTOM_SERVICES)
    issue('services', `Можно добавить не больше ${MAX_CUSTOM_SERVICES} сервисов.`);
  const usedNames = new Set<string>(BUILTIN_SERVICES.map((service) => service.name.toLowerCase()));
  const usedIds = new Set<string>(BUILTIN_SERVICES.map((service) => service.id));
  serviceList.slice(0, MAX_CUSTOM_SERVICES).forEach((raw, index) => {
    const at = `services.${index}`;
    if (!isRecord(raw)) {
      issue(at, 'Некорректное описание сервиса.');
      return;
    }

    const name = normalizeServiceName(raw.name);
    if (!name.ok) {
      issue(`${at}.name`, name.message);
      return;
    }
    const nameKey = name.name.toLowerCase();
    if (usedNames.has(nameKey)) {
      issue(`${at}.name`, `Сервис «${name.name}» уже есть в списке.`);
      return;
    }

    const rawDomains = raw.domains;
    if (!Array.isArray(rawDomains)) {
      issue(`${at}.domains`, 'Список доменов имеет неверный формат.');
      return;
    }
    if (rawDomains.length > MAX_DOMAINS_PER_SERVICE)
      issue(`${at}.domains`, `У сервиса не больше ${MAX_DOMAINS_PER_SERVICE} доменов.`);
    const domains: string[] = [];
    rawDomains.slice(0, MAX_DOMAINS_PER_SERVICE).forEach((value, domainIndex) => {
      const result = normalizeDomain(value);
      if (!result.ok) {
        issue(
          `${at}.domains.${domainIndex}`,
          `${typeof value === 'string' ? `«${value.slice(0, 60)}»: ` : ''}${result.message}`,
        );
        return;
      }
      if (!domains.includes(result.domain)) domains.push(result.domain);
    });
    if (!domains.length) {
      issue(`${at}.domains`, 'Укажите хотя бы один домен.');
      return;
    }

    let url: string | null = null;
    if (raw.url !== undefined && raw.url !== null && raw.url !== '') {
      const parsed = normalizeProbeUrl(raw.url, domains);
      if (parsed.ok) url = parsed.url;
      else issue(`${at}.url`, parsed.message);
    }

    let id = typeof raw.id === 'string' && ID_PATTERN.test(raw.id) && !usedIds.has(raw.id) ? raw.id : '';
    while (!id || usedIds.has(id)) id = idFactory();
    usedIds.add(id);
    usedNames.add(nameKey);
    settings.services.push({
      id,
      name: name.name,
      domains,
      url,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    });
  });

  if (input.zapretApps !== undefined) {
    const apps = parseAppList(input.zapretApps);
    if (!Array.isArray(input.zapretApps) || apps.length !== input.zapretApps.length)
      issue('zapretApps', 'Выберите до 100 разных программ из списка установленных приложений.');
    if (apps.length) settings.zapretApps = apps;
  }

  // Update check switch.
  if (input.useGitHubLogin === true) settings.useGitHubLogin = true;
  if (typeof input.checkUpdates === 'boolean') settings.checkUpdates = input.checkUpdates;
  else if (input.checkUpdates !== undefined) issue('checkUpdates', 'Значение должно быть «включено» или «выключено».');

  // Automatic search mode.
  if (input.autoSearch === 'fast' || input.autoSearch === 'full') settings.autoSearch = input.autoSearch;
  else if (input.autoSearch !== undefined) issue('autoSearch', 'Режим автоподбора должен быть «быстрый» или «полный».');

  // Exclusions.
  const rawExclusions = input.exclusions;
  if (rawExclusions !== undefined && !Array.isArray(rawExclusions))
    issue('exclusions', 'Список исключений имеет неверный формат.');
  const exclusionList = Array.isArray(rawExclusions) ? rawExclusions : [];
  if (exclusionList.length > MAX_EXCLUSIONS)
    issue('exclusions', `Можно добавить не больше ${MAX_EXCLUSIONS} исключений.`);
  exclusionList.slice(0, MAX_EXCLUSIONS).forEach((value, index) => {
    const at = `exclusions.${index}`;
    const result = normalizeDomain(value);
    if (!result.ok) {
      issue(at, `${typeof value === 'string' ? `«${value.slice(0, 60)}»: ` : ''}${result.message}`);
      return;
    }
    if (settings.exclusions.includes(result.domain)) return;
    const owner = settings.services.find((service) =>
      service.domains.some((domain) => isSameOrSubdomain(domain, result.domain)),
    );
    if (owner) {
      issue(at, `Исключение «${result.domain}» перекрывает домен сервиса «${owner.name}». Уберите одно из двух.`);
      return;
    }
    const builtinOwner = BUILTIN_SERVICES.find(
      ({ id }) =>
        settings.builtin[id] && builtinDecisiveHosts(id).some((host) => isSameOrSubdomain(host, result.domain)),
    );
    if (builtinOwner) {
      issue(
        at,
        `Исключение «${result.domain}» мешает проверке ${builtinOwner.name}. Выключите проверку сервиса или уберите исключение.`,
      );
      return;
    }
    settings.exclusions.push(result.domain);
  });

  return { settings, issues };
}

/**
 * Reads stored preferences of any known format.
 *
 * v1 (no `version`, only `enabled`/`lastStrategy`) is migrated by attaching default settings;
 * broken or unknown fields fall back to defaults field by field instead of discarding the file.
 */
export function parsePreferences(raw: unknown, idFactory: IdFactory = randomId): Preferences {
  const result = defaultPreferences();
  if (!isRecord(raw)) return result;
  if (typeof raw.enabled === 'boolean') result.enabled = raw.enabled;
  if (typeof raw.lastStrategy === 'string' && STRATEGY_ID_PATTERN.test(raw.lastStrategy))
    result.lastStrategy = raw.lastStrategy;
  // v1-v3 files have no `generatedStrategy`: it stays null.
  result.generatedStrategy = parseGeneratedStrategy(raw.generatedStrategy);
  if (raw.settings !== undefined) result.settings = validateSettings(raw.settings, idFactory).settings;
  // v1/v2 files have no `updates`: they keep the defaults (checking on, never checked).
  if (isRecord(raw.updates)) result.updates = parseUpdatePreferences(raw.updates);
  // v1-v4 files have no `vpn`: the experimental VPN stays off.
  result.vpn = parseVpnSettings(raw.vpn);
  return result;
}

const ZAPRET_VERSION_PATTERN = /^v\d{1,3}(?:\.\d{1,3}){1,3}$/;

/**
 * The preferences file is user-writable, so every chain is accepted only if it is exactly a candidate of the
 * blockcheck generator for its protocol (`args`: TLS, `httpArgs`: HTTP, `quicArgs`: QUIC); the id and the name
 * are rebuilt from the candidates, never taken from the file. Files written before HTTP and QUIC were searched
 * have only `args` and read as a TLS-only strategy.
 */
export function parseGeneratedStrategy(raw: unknown): GeneratedStrategy | null {
  if (!isRecord(raw)) return null;
  const resolved = resolveStoredStrategy(raw);
  if (!resolved) return null;
  const created = typeof raw.createdAt === 'string' ? new Date(raw.createdAt) : null;
  if (!created || Number.isNaN(created.getTime())) return null;
  if (typeof raw.zapretVersion !== 'string' || !ZAPRET_VERSION_PATTERN.test(raw.zapretVersion)) return null;
  const strategy: GeneratedStrategy = {
    id: resolved.id,
    name: resolved.name,
    args: [...resolved.tls.args],
    createdAt: created.toISOString(),
    zapretVersion: raw.zapretVersion,
  };
  const lastSuccess = typeof raw.lastSuccessAt === 'string' ? new Date(raw.lastSuccessAt) : null;
  if (lastSuccess && !Number.isNaN(lastSuccess.getTime())) strategy.lastSuccessAt = lastSuccess.toISOString();
  if (resolved.http) strategy.httpArgs = [...resolved.http.args];
  if (resolved.quic) strategy.quicArgs = [...resolved.quic.args];
  return strategy;
}

function parseUpdatePreferences(raw: Record<string, unknown>): UpdatePreferences {
  const result = defaultUpdatePreferences();
  if (typeof raw.lastCheckedAt === 'number' && Number.isSafeInteger(raw.lastCheckedAt) && raw.lastCheckedAt >= 0)
    result.lastCheckedAt = raw.lastCheckedAt;
  const dismissed = parseVersion(raw.dismissedVersion);
  if (dismissed && dismissed.prerelease === null)
    result.dismissedVersion = `${dismissed.major}.${dismissed.minor}.${dismissed.patch}`;
  result.latest = normalizeRelease(raw.latest);
  return result;
}

export function serializePreferences(preferences: Preferences): string {
  return JSON.stringify({ version: PREFERENCES_VERSION, ...preferences });
}

/** Handy for callers that only need to know which services to check. */
export const checkedCustomServices = (settings: UserSettings): CustomService[] =>
  settings.services.filter((service) => service.enabled);
