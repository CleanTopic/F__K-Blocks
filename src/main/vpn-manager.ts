import { CiscoIsolation } from './cisco-isolation';
import type { CiscoIsolationState } from '../shared/contracts';
import { existsSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { win32 } from 'node:path';
import type {
  AppRule,
  CiscoStatus,
  VpnAppList,
  VpnPhase,
  VpnProfileInfo,
  VpnProfileKind,
  VpnResult,
  VpnRoutingMode,
  VpnSettings,
  VpnState,
} from '../shared/contracts';
import {
  isChatGptPackage,
  isStorePath,
  MAX_VPN_APPS,
  MAX_VPN_IMPORT_BYTES,
  normalizeAppPath,
  macAppRules,
  localMacSandbox,
  appFileName,
  appKey,
  isRoutingMode,
  movedStorePath,
  withApp,
  withoutApp,
} from '../shared/vpn';
import { TUN_ADDRESS } from '../vpn/singbox-config';
import type { StoredProfile, ImportResult } from './vpn-store';

// A macOS Sandbox without VLESS assignments runs the same TUN engine, without a remote profile.
export type BackendProfile = StoredProfile | { kind: 'sandbox' };
const engineKind = (profile: BackendProfile) => (profile.kind === 'sandbox' ? 'vless' : profile.kind);

export interface VpnRules {
  ciscoApps?: readonly string[];
  ciscoAdapter?: string;
  ciscoAddress?: string;
  bypassApps: readonly string[];
  blockedApps: readonly string[];
  routingMode: VpnRoutingMode;
  selectedApps: readonly string[];
  /** Strict DNS is on: the engine must not need a DNS query to reach the server (see `resolveServer`). */
  strictDns?: boolean;
  macKillSwitch?: boolean;
  macos?: boolean;
}

/** One way to run a profile (sing-box for VLESS, the AmneziaWG tunnel service for AWG). */
export interface VpnBackend {
  /** Whether the engine files are installed (see scripts/fetch-engines). */
  isInstalled(): Promise<boolean>;
  /** Starts the tunnel; resolves when it is up. Rejects with a user-readable Russian message. */
  start(profile: BackendProfile, rules: VpnRules, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  isRunning(): boolean;
  /** Synchronous last resort for a hung shutdown; the engine process is killed without waiting. */
  killNow?(): void;
  /** Whether traffic really passes through the tunnel (the watchdog asks this periodically). */
  probe(): Promise<boolean>;
  /** Called when the tunnel goes down by itself. */
  onExit(listener: () => void): () => void;
  getLog(): string[];
  /** Best-effort removal of leftovers of an earlier run (a tunnel service, a config file). */
  cleanup(): Promise<void>;
  dispose(): Promise<void>;
}

export interface VpnFirewallLike {
  apply(paths: readonly string[]): Promise<void>;
  clear(): Promise<void>;
}

/** Firewall rules that keep the selected programs offline unless their traffic leaves through the tunnel. */
export interface VpnKillSwitchLike {
  requestClose(programs: readonly string[]): Promise<void>;
  apply(
    programs: readonly string[],
    tunnelAddresses: readonly string[],
    options?: { strictDns?: boolean },
  ): Promise<void>;
  clear(): Promise<void>;
  clearDns(): Promise<void>;
  /** Whether rules are installed (they outlive the app, so this is asked at startup). */
  isActive(): Promise<boolean>;
}

/** Watchdog timing; the defaults suit real use, tests shrink them. */
export interface VpnTiming {
  probeIntervalMs: number;
  /** Consecutive failed probes that count as "the tunnel is dead". */
  probeFailures: number;
  /** Delays between reconnect attempts; the last one repeats. */
  backoffMs: readonly number[];
  /** How long a freshly started tunnel may take to pass its first request before the start counts as failed. */
  confirmMs?: number;
  /** Pause between those first requests. */
  confirmGapMs?: number;
}

export const DEFAULT_VPN_TIMING: VpnTiming = {
  probeIntervalMs: 20_000,
  probeFailures: 3,
  backoffMs: [2_000, 4_000, 8_000, 16_000, 32_000, 60_000],
};

export interface VpnProfiles {
  list(): Promise<VpnProfileInfo[]>;
  get(id: string): Promise<StoredProfile | null>;
  import(text: string, nameHint?: string): Promise<ImportResult>;
  refreshSubscription(id: string): Promise<ImportResult>;
  remove(id: string): Promise<boolean>;
}

export interface VpnManagerDeps {
  /** False outside Windows and macOS. */
  supported: boolean;
  /** macOS: TUN through the elevated engine only (no AmneziaWG or Windows firewall). */
  macos?: boolean;
  browserProxyActive?(): boolean;
  macFilter?: { lock: string; release(): Promise<boolean> };
  cisco?: { installed(): Promise<boolean>; open(): Promise<boolean> };
  readSettings(): Promise<VpnSettings>;
  writeSettings(settings: VpnSettings): Promise<void>;
  profiles: VpnProfiles;
  backends: Record<VpnProfileKind, VpnBackend>;
  firewall?: VpnFirewallLike;
  killSwitch?: VpnKillSwitchLike;
  ciscoGuard?: VpnKillSwitchLike;
  ciscoStatus?(): Promise<CiscoStatus>;
  timing?: VpnTiming;
  /** Paths of the installed programs (an up-to-date scan); used to follow a Store package that moved on an update. */
  installedPaths?(): Promise<readonly string[]>;
  /** Whether a saved program still exists; defaults to the file system. */
  fileExists?(file: string): boolean;
  /** Diagnostic journal of the application (what changed and why). */
  log?(message: string): void;
  /** Shows the file dialog for a program; null when the user cancelled. */
  pickProgram(): Promise<string | null>;
  /** Shows the file dialog for a .conf; null when the user cancelled. */
  pickConfigFile(): Promise<{ text: string; name: string } | null>;
  onState(state: VpnState): void;
}

const fail = (message: string): VpnResult => ({ ok: false, message });
/** File names only: the journal is pasted into bug reports and folders name the user. */
const names = (paths: readonly string[]): string => paths.slice(0, 10).map(appFileName).join(', ');

const BLOCKED_DETAIL = 'Интернет для выбранных программ заблокирован: VPN не подключён.';
const CAN_CHANGE: readonly VpnPhase[] = ['off', 'error', 'blocked'];
const LISTS: readonly VpnAppList[] = ['bypass', 'blocked', 'selected'];
const LIST_FIELD = { bypass: 'bypassApps', blocked: 'blockedApps', selected: 'selectedApps' } as const;

// ChatGPT delegates some network requests to the Codex executable inside its MSIX package.
export function sandboxPrograms(paths: readonly string[], installed = existsSync): readonly string[] {
  let result = paths;
  for (const file of paths) {
    if (!isChatGptPackage(file)) continue;
    const helper = win32.join(win32.dirname(file), 'resources', 'codex.exe');
    if (installed(helper)) result = withApp(result, helper);
  }
  return result;
}

/** The programs that must have no network outside the tunnel (only in `selected` mode, and only if the user wants it). */
const protectedPrograms = (settings: VpnSettings): readonly string[] =>
  settings.killSwitch && settings.routingMode === 'selected' ? sandboxPrograms(settings.selectedApps) : [];

const PATH_FIELDS = ['selectedApps', 'bypassApps', 'blockedApps', 'ciscoApps', 'zapretApps'] as const;

/** `settings` with every moved Store path replaced in all program lists (a program stays in the list it was in). */
function applyMoves(settings: VpnSettings, moves: ReadonlyMap<string, string>): VpnSettings {
  const next = { ...settings };
  for (const field of PATH_FIELDS) {
    const list = settings[field];
    if (!list) continue;
    next[field] = list.reduce(
      (moved, file) => (moves.has(file) ? withApp(withoutApp(moved, file), moves.get(file)!) : moved),
      [...list],
    );
  }
  return next;
}

/** Strict DNS only makes sense together with the rules it belongs to; it is on unless the user switched it off. */
const strictDnsOf = (settings: VpnSettings): boolean =>
  settings.strictDns !== false && protectedPrograms(settings).length > 0;

/** The tunnel's own addresses: the kill switch lets a program out only from one of them. */
const tunnelAddresses = (profile: BackendProfile): readonly string[] =>
  profile.kind === 'awg' ? profile.awg.addresses : TUN_ADDRESS;

/** AmneziaWG has no per-program routing; the program lists only matter to the kill switch there. */
const rulesFor = (profile: BackendProfile, settings: VpnSettings, macos = false): VpnRules =>
  macos
    ? {
        bypassApps: settings.bypassApps,
        blockedApps: settings.blockedApps,
        routingMode: settings.routingMode,
        selectedApps: settings.selectedApps,
        macos: true,
        ...(settings.macKillSwitch ? { macKillSwitch: true } : {}),
      }
    : profile.kind === 'vless'
      ? {
          bypassApps: sandboxPrograms([...settings.bypassApps, ...(settings.zapretApps ?? [])]),
          blockedApps: settings.blockedApps,
          routingMode: settings.routingMode,
          selectedApps: sandboxPrograms(settings.selectedApps),
          strictDns: strictDnsOf(settings),
        }
      : { bypassApps: [], blockedApps: [], routingMode: 'all', selectedApps: [] };

/**
 * State machine of the experimental VPN. Commands are serialised and every failure is mapped to a short Russian
 * message. Sandbox rules survive connection failures and disconnects until explicitly removed.
 */
function appRules(settings: VpnSettings): AppRule[] {
  const result = new Map<string, AppRule>();
  const add = (paths: string[] | undefined, route: AppRule['route']) => {
    for (const path of paths ?? []) result.set(appKey(path), { path, route });
  };
  add(settings.bypassApps, 'direct');
  add(settings.zapretApps, 'zapret');
  if (settings.routingMode === 'selected') add(settings.selectedApps, 'vless');
  add(settings.ciscoApps, 'cisco');
  return [...result.values()];
}

export class VpnManager {
  private isolation = new CiscoIsolation();
  ciscoIsolation(enabled?: boolean): Promise<CiscoIsolationState> {
    return this.serial(async () => {
      if (enabled === undefined || this.deps.macos) return this.isolation.state();
      if (enabled === false) return this.isolation.stop();
      const unavailable = (message: string) => ({ ...this.isolation.state(), message });
      if (!this.deps.supported || this.closed || !CAN_CHANGE.includes(this.phase))
        return unavailable('Сначала отключите встроенный VPN.');
      const paths = (await this.deps.readSettings()).ciscoApps;
      if (!paths?.length) return unavailable('Назначьте приложениям маршрут Cisco и сохраните.');
      const status = await this.deps.ciscoStatus?.();
      if (!status?.connected) return unavailable('Сначала подключите Cisco.');
      await this.guardCisco(paths, status, false);
      return this.isolation.apply(status, sandboxPrograms(paths));
    });
  }
  private ciscoKey = '';
  private boundAdapter?: string;
  private boundCiscoAddress?: string;
  private tunnelGuard?: { paths: string[]; status: CiscoStatus };
  private async removeTunAllowance() {
    const saved = this.tunnelGuard;
    if (saved) await this.guardCisco(saved.paths, saved.status, false);
  }

  private async guardCisco(paths: string[], status: CiscoStatus, tun: boolean) {
    const guard = this.deps.ciscoGuard;
    if (!guard) throw new Error('Для Cisco нужен брандмауэр Windows.');
    const addresses = status.connected && status.adapter ? [...status.addresses, ...(tun ? TUN_ADDRESS : [])] : [];
    const key = JSON.stringify([paths, addresses]);
    if (key === this.ciscoKey) return;
    if (paths.length) {
      await guard.apply(sandboxPrograms(paths), addresses);
      this.note(`Cisco: сеть разрешена только через адаптер Cisco для ${names(paths)}${tun ? ' и туннель VPN' : ''}.`);
    } else {
      await guard.clear();
      this.note('Cisco: ограничения сети сняты.');
    }
    this.tunnelGuard = tun && status.connected ? { paths, status } : undefined;
    this.ciscoKey = key;
  }

  refreshCisco(status: CiscoStatus): Promise<void> {
    return this.serial(async () => {
      if (this.closed || this.deps.macos) return;
      const paths = (await this.deps.readSettings()).ciscoApps;
      if (!paths?.length) return;
      if (this.isolation.state().enabled) await this.isolation.apply(status, sandboxPrograms(paths));
      const tun = this.session?.profile.kind === 'vless';
      await this.guardCisco(paths, status, tun && this.boundAdapter === status.adapter);
      if (tun && this.phase === 'on' && status.connected && this.boundAdapter !== status.adapter)
        this.beginReconnect('Изменился адаптер Cisco. Обновляем маршруты…');
    });
  }

  applyRoutes(raw: unknown, accepts: (file: unknown) => boolean): Promise<VpnResult> {
    return this.serial(async () => {
      if (!this.deps.supported || this.closed || !(CAN_CHANGE.includes(this.phase) || this.phase === 'on'))
        return fail('Дождитесь завершения подключения VPN.');
      if (!Array.isArray(raw) || raw.length > MAX_VPN_APPS) return fail('Можно выбрать до 100 программ.');
      const current = await this.deps.readSettings();
      if (this.deps.macos) {
        if (!CAN_CHANGE.includes(this.phase) || this.session) return fail('Отключите VPN перед изменением маршрутов.');
        const rules = macAppRules(raw);
        if (
          !rules ||
          rules.some(
            (r) => !accepts(r.path) && !current.macRoutes?.some((old) => old.path === r.path && old.route === r.route),
          )
        )
          return fail('Обновите список приложений и проверьте маршруты.');
        if (current.macKillSwitch && rules.some((r) => r.route !== 'block'))
          return fail('Сначала выключите Kill Switch. Он требует полного VPN без прямых маршрутов.');
        await this.deps.writeSettings({ ...current, macRoutes: rules });
        return this.result();
      }
      const saved = appRules(current);
      const known = new Set(saved.map((r) => appKey(r.path)));
      const keys = new Set<string>();
      const groups: Record<Exclude<AppRule['route'], 'block'>, string[]> = {
        direct: [],
        cisco: [],
        vless: [],
        zapret: [],
      };
      for (const rule of raw) {
        const checked = normalizeAppPath(rule?.path);
        if (!checked.ok || typeof rule.route !== 'string' || !Object.hasOwn(groups, rule.route))
          return fail('Некорректное правило маршрутизации.');
        const key = appKey(checked.path);
        if (keys.has(key) || (!known.has(key) && !accepts(checked.path)))
          return fail('Обновите список установленных программ.');
        if (current.blockedApps.some((p) => appKey(p) === key))
          return fail('Сначала снимите блокировку программы в VPN.');
        keys.add(key);
        groups[rule.route as keyof typeof groups].push(checked.path);
      }
      const profile = current.activeProfileId ? await this.deps.profiles.get(current.activeProfileId) : null;
      const owners = new Set<string>();
      for (const path of keys) {
        for (const candidate of sandboxPrograms([path])) {
          if (owners.has(appKey(candidate)))
            return fail('Для приложения и его сетевого процесса оставьте одно назначение.');
          owners.add(appKey(candidate));
        }
      }
      if (groups.vless.length && profile?.kind !== 'vless') return fail('Выберите профиль VLESS в разделе VPN.');
      if (this.session?.profile.kind === 'awg') return fail('Сначала отключите AmneziaWG.');
      const next: VpnSettings = {
        ...current,
        selectedApps: groups.vless,
        routingMode: groups.vless.length || groups.cisco.length ? 'selected' : current.routingMode,
        killSwitch: groups.vless.length ? true : current.killSwitch,
        bypassApps: groups.direct,
        zapretApps: groups.zapret,
        ciscoApps: groups.cisco,
      };
      const hasCisco = !!(current.ciscoApps?.length || groups.cisco.length);
      const status = hasCisco ? await this.deps.ciscoStatus?.() : undefined;
      if (hasCisco && !status) return fail('Не удалось проверить Cisco.');
      if (status) {
        try {
          await this.guardCisco(groups.cisco, status, false);
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'Ошибка брандмауэра Cisco.');
        }
      }
      const result = await this.editApps(() => next, this.phase === 'on');
      if (result.ok && status && this.isolation.state().enabled) {
        const filter = await this.isolation.apply(status, sandboxPrograms(groups.cisco));
        if (filter.enabled && !filter.active) return fail('Маршруты сохранены. ' + filter.message);
      }
      if (status && !result.ok) {
        try {
          await this.guardCisco(
            current.ciscoApps ?? [],
            status,
            !!this.session && this.boundAdapter === status.adapter,
          );
        } catch (error) {
          return fail(error instanceof Error ? error.message : 'Ошибка брандмауэра Cisco.');
        }
      }

      return result;
    });
  }
  private phase: VpnPhase = 'off';
  private detail = '';
  private abort: AbortController | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private activeKind: VpnProfileKind | null = null;
  private offExit: (() => void) | null = null;
  private closed = false;
  /** The profile and settings of the running connection, reused by reconnects. */
  private session: { profile: BackendProfile; settings: VpnSettings } | null = null;
  private killSwitchHeld = false;
  /** The user asked to be connected (and has not disconnected): a returning network may bring the tunnel back. */
  private wantConnected = false;
  private watchTimer: NodeJS.Timeout | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private failures = 0;
  private attempts = 0;
  private probing = false;
  private readonly timing: VpnTiming;

  private readonly deps: VpnManagerDeps;

  constructor(deps: VpnManagerDeps) {
    // Never import Windows executable lists or firewall settings into a Mac tunnel.
    this.deps = deps.macos
      ? {
          ...deps,
          writeSettings: async ({ macRoutes, macKillSwitch, experimental, activeProfileId }) =>
            deps.writeSettings({
              ...(await deps.readSettings()),
              macRoutes,
              macKillSwitch,
              experimental,
              activeProfileId,
            }),
          readSettings: async () => {
            const saved = await deps.readSettings();
            const routes = macAppRules(saved.macRoutes) ?? [];
            const paths = (route: AppRule['route']) => routes.filter((r) => r.route === route).map((r) => r.path);
            const selectedApps = paths('vless');
            return {
              ...saved,
              macRoutes: routes,
              routingMode: routes.length && !saved.macKillSwitch ? 'selected' : 'all',
              bypassApps: paths('direct'),
              blockedApps: paths('block'),
              selectedApps,
              ciscoApps: paths('cisco'),
              blockWithFirewall: false,
              killSwitch: false,
              zapretApps: [],
            };
          },
        }
      : deps;
    this.timing = deps.timing ?? DEFAULT_VPN_TIMING;
  }

  /**
   * Removes leftovers of a previous run (a crash can leave a tunnel service or firewall rules behind), except the
   * kill-switch rules: they are the point of surviving a crash. Their presence puts the VPN into `blocked`.
   */
  initialize(): Promise<void> {
    return this.serial(async () => {
      if (!this.deps.supported) return;
      await this.deps.firewall?.clear().catch(() => undefined);
      for (const backend of Object.values(this.deps.backends)) await backend.cleanup().catch(() => undefined);
      await this.restoreProtection();
    });
  }

  /**
   * The saved selection is the truth: rules lost while the app was closed (a firewall reset, an antivirus, a failed
   * query) must not leave the programs online. Rules with no saved selection behind them are kept as a recovery path.
   */
  private async restoreProtection(): Promise<void> {
    const settings = await this.followStoreUpdates(await this.deps.readSettings());
    const programs = protectedPrograms(settings);
    const killSwitch = this.deps.killSwitch;
    let failure = '';
    let applied = false;
    if (programs.length && killSwitch) {
      try {
        await killSwitch.apply(programs, [], { strictDns: false });
        applied = true;
        this.note(`Запуск: правила kill switch созданы заново для ${programs.length} программ.`);
      } catch (error) {
        failure = error instanceof Error ? error.message : 'Не удалось создать правила брандмауэра.';
        this.note(`Запуск: не удалось создать правила kill switch: ${failure}`);
      }
    }
    if (!applied && killSwitch && (await killSwitch.isActive().catch(() => true))) await this.restoreSystemDns();
    if (applied || (await killSwitch?.isActive().catch(() => false))) {
      this.killSwitchHeld = true;
      await this.emit('blocked', BLOCKED_DETAIL);
    } else if (programs.length) {
      await this.emit('error', `Выбранные программы не защищены: ${failure || 'правила брандмауэра не найдены.'}`);
    }
  }

  /**
   * An update of a Store package moves its programs to a new folder: rules and routes for the old path would protect
   * nothing. Saved paths that no longer exist are replaced by the same file of the newer package version.
   */
  private async followStoreUpdates(settings: VpnSettings): Promise<VpnSettings> {
    const moves = await this.storeMoves(settings);
    if (!moves.size) return settings;
    const next = applyMoves(settings, moves);
    await this.deps.writeSettings(next);
    return next;
  }

  /** Old path -> path of the same file in the newer package version, for every saved Store path that no longer exists. */
  private async storeMoves(settings: VpnSettings): Promise<Map<string, string>> {
    const exists = this.deps.fileExists ?? existsSync;
    const stale = new Set(
      PATH_FIELDS.flatMap((field) => (settings[field] ?? []).filter((file) => isStorePath(file) && !exists(file))),
    );
    const moves = new Map<string, string>();
    if (!stale.size || !this.deps.installedPaths) return moves;
    const known = await this.deps.installedPaths().catch(() => []);
    for (const file of stale) {
      const target = movedStorePath(file, known);
      if (!target) continue;
      moves.set(file, target);
      this.note(`Программа Microsoft Store обновилась, путь изменён: ${file} → ${target}`);
    }
    return moves;
  }

  /**
   * The same repair for a running connection (after sleep, a network change or before a retry): the new path goes into
   * the saved settings, the kill switch rules and the session, so the next engine start uses it. Returns true when a
   * path moved and a running engine therefore has to be restarted to pick it up.
   */
  private async followStoreInSession(): Promise<boolean> {
    const session = this.session;
    if (!session || this.deps.macos) return false;
    const moves = await this.storeMoves(session.settings);
    if (!moves.size || session !== this.session) return false;
    const stored = await this.deps.readSettings();
    await this.deps.writeSettings(applyMoves(stored, moves));
    const before = protectedPrograms(session.settings);
    session.settings = applyMoves(session.settings, moves);
    const after = protectedPrograms(session.settings);
    if (this.deps.killSwitch && after.length && after.join('|') !== before.join('|'))
      await this.deps.killSwitch.apply(after, tunnelAddresses(session.profile), {
        strictDns: strictDnsOf(session.settings),
      });
    return true;
  }

  private refuse(message: string): VpnResult {
    this.note(`Отказ: ${message}`);
    return fail(message);
  }

  private appliedNote(programs: readonly string[], strictDns = false): string {
    const base = `Правила kill switch применены: ${programs.length} программ (${names(programs)}).`;
    return strictDns
      ? `${base} Строгая защита DNS действует до отключения VPN, включая автоматическое переподключение.`
      : base;
  }

  private note(message: string): void {
    this.deps.log?.(message);
  }

  private needsMacRecovery() {
    return !!(
      this.deps.macos &&
      this.deps.macFilter &&
      !this.session &&
      (this.phase === 'off' || this.phase === 'error') &&
      existsSync(this.deps.macFilter.lock)
    );
  }

  async getState(): Promise<VpnState> {
    const settings = await this.deps.readSettings();
    const profiles = await this.deps.profiles.list();
    const active = profiles.find((profile) => profile.id === settings.activeProfileId) ?? null;
    const kind = this.activeKind ?? (this.deps.macos ? 'vless' : active?.kind) ?? 'vless';
    return {
      appRoutes: this.deps.macos ? settings.macRoutes : appRules(settings),
      phase: this.phase,
      detail: this.detail,
      supported: this.deps.supported,
      ...(this.deps.macos ? { macos: true } : {}),
      ...(this.needsMacRecovery() ? { macRecovery: true } : {}),
      ciscoInstalled: this.deps.supported && !!(await this.deps.cisco?.installed()),
      engineInstalled: this.deps.supported ? await this.deps.backends[kind].isInstalled() : false,
      killSwitchActive: this.killSwitchHeld || !!(this.deps.macos && this.session?.settings.macKillSwitch),
      settings: { ...settings, activeProfileId: active ? active.id : null },
      profiles,
      log: this.activeKind ? this.deps.backends[this.activeKind].getLog().slice(-50) : this.lastLog(),
    };
  }

  private lastLogLines: string[] = [];
  private lastLog(): string[] {
    return this.lastLogLines;
  }

  private async result(): Promise<VpnResult> {
    return { ok: true, state: await this.getState() };
  }

  private async emit(phase: VpnPhase, detail: string): Promise<void> {
    if (phase !== this.phase || detail !== this.detail)
      this.note(`Состояние VPN: ${this.phase} → ${phase}${detail ? `. ${detail}` : ''}`);
    this.phase = phase;
    this.detail = detail;
    if (this.closed) return;
    try {
      this.deps.onState(await this.getState());
    } catch {
      /* a failing listener must not break the state machine */
    }
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  setExperimental(enabled: boolean): Promise<VpnResult> {
    return this.serial(async () => {
      if (typeof enabled !== 'boolean') return fail('Некорректное значение.');
      if (!enabled && (this.killSwitchHeld || !CAN_CHANGE.includes(this.phase))) return fail('Сначала отключите VPN.');
      await this.update((settings) => ({ ...settings, experimental: enabled }));
      return this.result();
    });
  }

  openCisco(): Promise<VpnResult> {
    return this.serial(async () => {
      if (!CAN_CHANGE.includes(this.phase)) return fail('Сначала отключите встроенный VPN.');
      if (!this.deps.supported || !(await this.deps.cisco?.open()))
        return fail('Не удалось открыть Cisco Secure Client или AnyConnect. Проверьте установку клиента.');
      return this.result();
    });
  }

  private async imported(result: ImportResult): Promise<VpnResult> {
    if (!result.ok) return fail(result.message);
    const { activeProfileId } = await this.deps.readSettings();
    if (!activeProfileId || !(await this.deps.profiles.get(activeProfileId)))
      await this.update((s) => ({ ...s, activeProfileId: result.info.id }));
    return { ok: true, state: await this.getState(), added: result.added, skipped: result.skipped };
  }

  private async importText(text: string, nameHint?: string): Promise<VpnResult> {
    if (typeof text !== 'string') return fail('Некорректные данные профиля.');
    if (Buffer.byteLength(text) > MAX_VPN_IMPORT_BYTES) return fail('Размер конфигурации не должен превышать 1 МиБ.');
    return this.imported(await this.deps.profiles.import(text, nameHint));
  }

  importProfile(text: string, nameHint?: string): Promise<VpnResult> {
    return this.serial(async () => {
      if (!CAN_CHANGE.includes(this.phase)) return fail('Сначала отключите VPN.');
      return this.importText(text, nameHint);
    });
  }

  importProfileFile(): Promise<VpnResult> {
    return this.serial(async () => {
      if (!CAN_CHANGE.includes(this.phase)) return fail('Сначала отключите VPN.');
      const picked = await this.deps.pickConfigFile();
      return picked ? this.importText(picked.text, picked.name) : fail('');
    });
  }

  refreshSubscription(id: string): Promise<VpnResult> {
    return this.serial(async () => {
      if (!CAN_CHANGE.includes(this.phase)) return fail('Сначала отключите VPN.');
      return this.imported(await this.deps.profiles.refreshSubscription(id));
    });
  }

  removeProfile(id: string): Promise<VpnResult> {
    return this.serial(async () => {
      const settings = await this.deps.readSettings();
      if (settings.activeProfileId === id && !CAN_CHANGE.includes(this.phase)) return fail('Сначала отключите VPN.');
      if (!(await this.deps.profiles.remove(id))) return fail('Профиль не найден.');
      if (settings.activeProfileId === id) {
        const rest = await this.deps.profiles.list();
        await this.update((s) => ({ ...s, activeProfileId: rest[0]?.id ?? null }));
      }
      return this.result();
    });
  }

  selectProfile(id: string): Promise<VpnResult> {
    return this.serial(async () => {
      if (!CAN_CHANGE.includes(this.phase)) return fail('Сначала отключите VPN.');
      if (!(await this.deps.profiles.get(id))) return fail('Профиль не найден.');
      await this.update((s) => ({ ...s, activeProfileId: id }));
      return this.result();
    });
  }

  addApp(list: VpnAppList, installedPath?: string): Promise<VpnResult> {
    return this.serial(async () => {
      if (!LISTS.includes(list)) return fail('Неизвестный список.');
      const picked = installedPath ?? (await this.deps.pickProgram());
      if (!picked) return fail('');
      const checked = normalizeAppPath(picked);
      if (!checked.ok) return fail(checked.message);
      // A program is in one list only: the new choice replaces the old one.
      return this.editApps((s) => {
        const next = { ...s };
        if (list === 'selected') {
          next.routingMode = 'selected';
          next.killSwitch = true;
        }
        for (const name of LISTS)
          next[LIST_FIELD[name]] =
            name === list ? withApp(s[LIST_FIELD[name]], checked.path) : withoutApp(s[LIST_FIELD[name]], checked.path);
        return next;
      });
    });
  }

  removeApp(list: VpnAppList, path: string): Promise<VpnResult> {
    return this.serial(async () => {
      if (!LISTS.includes(list)) return fail('Неизвестный список.');
      const key = typeof path === 'string' ? appKey(path) : '';
      const field = LIST_FIELD[list];
      return this.editApps((s) => ({ ...s, [field]: s[field].filter((item) => appKey(item) !== key) }));
    });
  }

  applySandbox(paths: unknown, accepts: (file: unknown) => boolean): Promise<VpnResult> {
    return this.serial(async () => {
      if (this.closed || this.phase !== 'on' || !this.session)
        return fail('Состояние VPN изменилось. Обновите список программ.');
      if (!Array.isArray(paths) || paths.length > MAX_VPN_APPS)
        return fail('Можно выбрать до ' + MAX_VPN_APPS + ' программ.');
      const current = await this.deps.readSettings();
      const selected: string[] = [];
      const keys = new Set<string>();
      for (const file of paths) {
        const path = normalizeAppPath(file);
        if (!path.ok || (!accepts(file) && !current.selectedApps.includes(file)))
          return fail('Обновите список установленных программ.');
        const key = appKey(path.path);
        if (!keys.has(key)) selected.push(path.path);
        keys.add(key);
      }
      const notSelected = (file: string) => !keys.has(appKey(file));
      return this.editApps(
        (s) => ({
          ...s,
          selectedApps: selected,
          killSwitch: true,
          routingMode: selected.length ? 'selected' : s.routingMode,
          blockedApps: s.blockedApps.filter(notSelected),
          bypassApps: s.bypassApps.filter(notSelected),
        }),
        true,
      );
    });
  }

  private async editApps(change: (settings: VpnSettings) => VpnSettings, reconnect = false): Promise<VpnResult> {
    const current = await this.deps.readSettings();
    const next = change(current);
    const reserved = new Set([...(next.ciscoApps ?? []), ...(next.zapretApps ?? [])].map(appKey));
    const clash = [...next.selectedApps, ...next.bypassApps, ...next.blockedApps].find((p) => reserved.has(appKey(p)));
    if (clash) {
      this.note(`Отказ: ${appFileName(clash)} уже назначена на маршрут Cisco или zapret в Sandbox.`);
      return fail('Сначала измените назначение программы в маршрутах Sandbox.');
    }
    if (next.selectedApps.length > MAX_VPN_APPS) return fail('Можно выбрать до ' + MAX_VPN_APPS + ' программ.');
    const live = reconnect ? this.session : null;
    const signal = this.abort?.signal;
    if (reconnect && (!live || this.phase !== 'on' || this.closed || signal?.aborted))
      return fail('Подключение VPN изменилось.');
    const before = protectedPrograms(current);
    const after = protectedPrograms(next);
    if (
      !reconnect &&
      before.length === after.length &&
      before.every((path, i) => path === after[i]) &&
      strictDnsOf(current) === strictDnsOf(next) &&
      (!after.length || this.killSwitchHeld)
    ) {
      await this.deps.writeSettings(next);
      this.noteRulesChanged();
      return this.result();
    }
    if (!reconnect && !CAN_CHANGE.includes(this.phase))
      return fail('Сначала отключите VPN, чтобы изменить список sandbox.');
    const firewall = this.deps.killSwitch;
    if (!this.deps.supported || !firewall) return fail('Для sandbox нужен брандмауэр Windows.');
    try {
      if (after.length) await firewall.apply(after, [], { strictDns: !!live && strictDnsOf(next) });
      else await firewall.clear();
      this.note(
        after.length
          ? this.appliedNote(after, !!live && strictDnsOf(next))
          : 'Правила kill switch сняты (список защищённых программ пуст).',
      );
      await this.deps.writeSettings(next);
    } catch (error) {
      // Restore the last saved selection if Windows or the preferences write failed.
      try {
        if (before.length)
          await firewall.apply(before, live ? tunnelAddresses(live.profile) : [], {
            strictDns: !!live && strictDnsOf(current),
          });
        else if (!this.killSwitchHeld) await firewall.clear();
      } catch {
        this.killSwitchHeld = await firewall.isActive().catch(() => this.killSwitchHeld);
        await this.emit(
          this.killSwitchHeld ? 'blocked' : 'error',
          'Не удалось восстановить правила sandbox. Проверьте брандмауэр Windows.',
        );
        return fail(this.detail);
      }
      return fail(error instanceof Error ? error.message : 'Не удалось обновить sandbox.');
    }
    this.killSwitchHeld = after.length > 0;
    if (reconnect) {
      // The new programs are blocked before stopping the old tunnel, including on a failed restart.
      this.stopTimers();
      const stopped = await this.stopConnection(false);
      // An empty selection means the tunnel stays off until the user picks an app or explicitly selects all.
      if (!stopped.ok || (next.routingMode === 'selected' && !next.selectedApps.length)) return stopped;
      if (this.closed || signal?.aborted) return this.result();
      return this.startConnection();
    }
    await this.emit(this.killSwitchHeld ? 'blocked' : 'off', this.killSwitchHeld ? BLOCKED_DETAIL : '');
    return this.result();
  }

  setBlockWithFirewall(enabled: boolean): Promise<VpnResult> {
    return this.serial(async () => {
      if (typeof enabled !== 'boolean') return fail('Некорректное значение.');
      await this.update((s) => ({ ...s, blockWithFirewall: enabled }));
      this.noteRulesChanged();
      return this.result();
    });
  }

  setRoutingMode(mode: VpnRoutingMode): Promise<VpnResult> {
    return this.serial(async () => {
      if (!isRoutingMode(mode)) return fail('Неизвестный режим.');
      if (mode === 'all' && this.killSwitchHeld) return fail('Сначала уберите защищённые программы из sandbox.');
      return this.editApps((s) => ({ ...s, routingMode: mode }));
    });
  }

  setKillSwitch(enabled: boolean): Promise<VpnResult> {
    return this.serial(async () => {
      if (typeof enabled !== 'boolean') return fail('Некорректное значение.');
      if (this.deps.macos) {
        if (this.session || !['off', 'error'].includes(this.phase)) return fail('Сначала отключите VPN.');
        const settings = await this.deps.readSettings();
        if (enabled && (settings.selectedApps.length || settings.bypassApps.length || settings.ciscoApps?.length))
          return fail('Уберите назначения VLESS, Cisco и «Напрямую» для полного VPN.');
        await this.deps.writeSettings({ ...settings, macKillSwitch: enabled });
        return this.result();
      }
      if (!enabled && this.killSwitchHeld) return fail('Сначала уберите защищённые программы из sandbox.');
      return this.editApps((s) => ({ ...s, killSwitch: enabled }));
    });
  }

  setStrictDns(enabled: boolean): Promise<VpnResult> {
    return this.serial(async () => {
      if (typeof enabled !== 'boolean') return fail('Некорректное значение.');
      if (!CAN_CHANGE.includes(this.phase)) return fail('Сначала отключите VPN.');
      return this.editApps((s) => ({ ...s, strictDns: enabled }));
    });
  }

  /** While connected, edited rules apply only after a reconnect; say so instead of pretending. */
  private noteRulesChanged(): void {
    if (this.phase === 'on') {
      this.detail = 'Настройки изменены: переподключите VPN, чтобы они заработали.';
      void this.getState().then((state) => !this.closed && this.deps.onState(state));
    }
  }

  get macSandboxActive(): boolean {
    return (
      !!this.deps.macos &&
      (this.phase === 'starting' ||
        !!this.session?.settings.macKillSwitch ||
        !!this.session?.settings.macRoutes?.length)
    );
  }

  connect(): Promise<VpnResult> {
    this.wantConnected = true;
    return this.serial(() => this.startConnection());
  }

  private async startConnection(): Promise<VpnResult> {
    if (this.needsMacRecovery()) return fail('Сначала снимите оставшийся фильтр в Sandbox.');
    if (this.deps.macos && this.session) return fail('Сначала отключите VPN и снимите блокировку.');
    if (this.phase !== 'off' && this.phase !== 'error' && this.phase !== 'blocked')
      return fail('VPN уже подключён или меняет состояние.');
    if (!this.deps.supported) return fail('VPN доступен только в Windows.');
    const settings = await this.followStoreUpdates(await this.deps.readSettings());
    if (this.isolation.state().enabled) return this.refuse('Сначала выключите изоляцию Cisco в Sandbox.');
    if (!settings.experimental) return fail('Включите экспериментальный режим.');
    const local = this.deps.macos && localMacSandbox(settings.macRoutes, settings.macKillSwitch);
    const profile: BackendProfile | null = local
      ? { kind: 'sandbox' }
      : settings.activeProfileId
        ? await this.deps.profiles.get(settings.activeProfileId)
        : null;
    if (!profile) return fail('Выберите профиль.');
    if (!this.deps.macos && settings.routingMode === 'selected' && !settings.selectedApps.length)
      return fail('Добавьте программы, которые должны работать через VPN.');
    if (
      this.deps.macos &&
      settings.macKillSwitch &&
      (settings.selectedApps.length || settings.bypassApps.length || settings.ciscoApps?.length)
    )
      return fail('Kill Switch требует полного VPN.');
    if (this.deps.macos && settings.macRoutes?.some((r) => !(this.deps.fileExists ?? existsSync)(r.path)))
      return fail('Приложение перемещено или удалено. Обновите маршруты Sandbox.');
    const backend = this.deps.backends[engineKind(profile)];
    if (this.deps.macos && profile.kind === 'awg')
      return fail('AmneziaWG на macOS не поддерживается. Выберите профиль VLESS.');
    if (profile.kind === 'awg' && settings.ciscoApps?.length)
      return this.refuse('AmneziaWG не работает вместе с назначениями Cisco: сначала снимите их в Sandbox.');
    if (!(await backend.isInstalled())) return fail('Движок VPN не установлен.');
    if (this.deps.macos && (settings.macRoutes?.length || settings.macKillSwitch) && this.deps.browserProxyActive?.())
      return fail(
        'Сначала отключите браузеры в разделе zapret. Локальный прокси мешает определять приложения в Sandbox.',
      );

    // Rules of an earlier run stay in force while we try again: a failed retry leaves the programs blocked.

    const controller = new AbortController();
    this.abort = controller;
    this.activeKind = engineKind(profile);
    this.attempts = 0;
    await this.emit('starting', 'Подключаем…');
    const useFirewall = settings.blockWithFirewall && settings.blockedApps.length > 0;
    try {
      const programs = protectedPrograms(settings);
      // Before the engine starts, so no program gets through while the tunnel is being set up.
      if (programs.length) {
        if (!this.deps.killSwitch) throw new Error('Kill switch недоступен.');
        await this.deps.killSwitch.apply(programs, tunnelAddresses(profile), { strictDns: strictDnsOf(settings) });
        this.note(this.appliedNote(programs, strictDnsOf(settings)));
        this.killSwitchHeld = true;
      } else if (this.killSwitchHeld) throw new Error('Сначала снимите прежнюю блокировку sandbox.');
      if (useFirewall) {
        await this.deps.firewall?.apply(settings.blockedApps);
        this.note(`Правила «запретить сеть» применены: ${names(settings.blockedApps)}.`);
      }
      await this.startBackend(backend, profile, settings, controller.signal);
      this.session = { profile, settings };
      this.watch();
      await this.emit('on', this.connectedDetail(profile, settings));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось подключиться.';
      this.lastLogLines = backend.getLog().slice(-50);
      this.offExit?.();
      this.offExit = null;
      const dnsError = strictDnsOf(settings) ? await this.restoreSystemDns() : '';
      await backend.stop().catch(() => undefined);
      if (backend.isRunning()) return this.stopFailed();
      await this.removeTunAllowance().catch(() => undefined);
      await this.deps.firewall?.clear().catch(() => undefined);
      this.activeKind = null;
      this.abort = null;
      this.session = null;
      if (!this.killSwitchHeld && protectedPrograms(settings).length)
        this.killSwitchHeld = (await this.deps.killSwitch?.isActive().catch(() => false)) ?? false;
      const failure = [message, dnsError].filter(Boolean).join(' ');
      await (this.killSwitchHeld ? this.emit('blocked', `${failure} ${BLOCKED_DETAIL}`) : this.emit('error', failure));
    }
    return this.result();
  }

  private connectedDetail(profile: BackendProfile, settings: VpnSettings): string {
    if (this.deps.macos && settings.macKillSwitch) return 'Подключено. Kill Switch для всего Mac включён.';
    if (this.deps.macos && settings.ciscoApps?.length)
      return 'Sandbox включён. Для приложений Cisco действуют маршруты корпоративного VPN.';
    if (this.deps.macos && settings.routingMode === 'selected' && !settings.selectedApps.length)
      return 'Sandbox включён. Разрешённые приложения выходят напрямую.';
    if (this.deps.macos && settings.routingMode === 'selected')
      return 'Подключено. Через VLESS идут только выбранные приложения.';
    if (profile.kind === 'awg' && settings.routingMode === 'selected')
      return 'Подключено. С AmneziaWG весь трафик идёт через туннель; список программ нужен только kill switch.';
    if (profile.kind === 'awg' && (settings.bypassApps.length || settings.blockedApps.length))
      return 'Подключено. Списки программ с AmneziaWG не применяются.';
    return 'Подключено.';
  }

  private async startBackend(
    backend: VpnBackend,
    profile: BackendProfile,
    settings: VpnSettings,
    signal: AbortSignal,
  ): Promise<void> {
    const rules = rulesFor(profile, settings, this.deps.macos === true);
    this.boundAdapter = undefined;
    this.boundCiscoAddress = undefined;
    if (profile.kind !== 'awg' && settings.ciscoApps?.length) {
      const status = await this.deps.ciscoStatus?.();
      if (!status) throw new Error('Не удалось проверить Cisco.');
      if (this.deps.macos && (!status.connected || !status.adapter || !/^utun[0-9]+$/.test(status.adapter)))
        throw new Error(status.message || 'Подключите Cisco Secure Client и проверьте интерфейс туннеля.');
      if (this.deps.macos) {
        const address = status.addresses.find(isIPv4);
        if (!address || !/^split /i.test(status.ipv4Mode ?? ''))
          throw new Error('Для Sandbox нужен IPv4 Split Tunnel в Cisco. Проверьте режим у администратора.');
        this.boundCiscoAddress = rules.ciscoAddress = address;
      }
      rules.ciscoApps = this.deps.macos ? settings.ciscoApps : sandboxPrograms(settings.ciscoApps);
      this.boundAdapter = rules.ciscoAdapter = status.connected ? status.adapter : undefined;
      if (!this.deps.macos) await this.guardCisco(settings.ciscoApps, status, true);
    }
    await backend.start(profile, rules, signal);
    if (signal.aborted) throw new Error('Подключение отменено.');
    this.offExit?.();
    this.offExit = backend.onExit(() => void this.onBackendExit(backend, engineKind(profile)));
    await this.confirmTunnel(backend, signal);
  }

  /** A started engine is not a working tunnel: "connected" is shown only after a request has really gone through. */
  private async confirmTunnel(backend: VpnBackend, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + (this.timing.confirmMs ?? 15_000);
    for (;;) {
      if (signal.aborted) throw new Error('Подключение отменено.');
      if (!backend.isRunning()) throw new Error('Движок VPN остановился сразу после запуска.');
      if (await backend.probe().catch(() => false)) return;
      if (Date.now() >= deadline)
        throw new Error('Туннель запущен, но трафик через него не проходит. Проверьте сервер VPN и сеть.');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, this.timing.confirmGapMs ?? 1000);
        function done() {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          resolve();
        }
        signal.addEventListener('abort', done, { once: true });
      });
    }
  }

  private async releaseKillSwitch(): Promise<void> {
    await this.deps.killSwitch?.clear();
    this.killSwitchHeld = false;
    this.note('Правила kill switch сняты по явной команде пользователя.');
  }

  private async onBackendExit(backend: VpnBackend, kind: VpnProfileKind): Promise<void> {
    if (this.phase !== 'on' || this.activeKind !== kind) return;
    this.lastLogLines = backend.getLog().slice(-50);
    this.beginReconnect('VPN остановился сам, восстанавливаем соединение…');
  }

  /** Watchdog: every interval a request must get through the tunnel; enough failures in a row start a reconnect. */
  private watch(): void {
    this.stopTimers();
    this.failures = 0;
    this.watchTimer = setInterval(() => void this.tick(), this.timing.probeIntervalMs);
    this.watchTimer.unref();
  }

  private async checkMacCisco(session: NonNullable<VpnManager['session']>): Promise<boolean> {
    const status = await this.deps.ciscoStatus?.().catch(() => undefined);
    if (session !== this.session || this.phase !== 'on') return false;
    if (
      status?.connected &&
      status.adapter === this.boundAdapter &&
      this.boundCiscoAddress &&
      status.addresses.includes(this.boundCiscoAddress) &&
      /^split /i.test(status.ipv4Mode ?? '')
    )
      return true;
    this.beginReconnect('Соединение с Cisco потеряно или изменились параметры туннеля.');
    return false;
  }

  private async tick(): Promise<void> {
    const session = this.session;
    if (this.phase !== 'on' || this.probing || !session) return;
    this.probing = true;
    if (this.deps.macos && session.settings.ciscoApps?.length && !(await this.checkMacCisco(session))) {
      this.probing = false;
      return;
    }
    const ok = await this.deps.backends[engineKind(session.profile)].probe().catch(() => false);
    this.probing = false;
    if (this.phase !== 'on' || session !== this.session) return;
    this.failures = ok ? 0 : this.failures + 1;
    if (this.failures >= this.timing.probeFailures) this.beginReconnect('Туннель не отвечает, переподключаем…');
  }

  private stopTimers(): void {
    clearInterval(this.watchTimer);
    clearTimeout(this.retryTimer);
    this.watchTimer = undefined;
    this.retryTimer = undefined;
  }

  /** Existing firewall rules stay in force. A failed close request must never prevent recovery. */
  private beginReconnect(reason: string): void {
    if (this.closed || this.abort?.signal.aborted) return;
    this.stopTimers();
    this.offExit?.();
    this.offExit = null;
    if (this.deps.macos) return void this.giveUpMac(reason);
    void this.emit('reconnecting', reason);
    if (this.killSwitchHeld && this.session) {
      const programs = protectedPrograms(this.session.settings);
      this.note(`Просим закрыть окна программ: ${names(programs)}. Интернет для них остаётся заблокирован.`);
      void this.deps.killSwitch?.requestClose(programs).catch(() => undefined);
    }
    this.scheduleRetry();
  }

  /**
   * macOS starts the engine through the system password dialog, so it is never restarted behind the user's back:
   * the engine is stopped and the user decides when to connect again.
   */
  private async giveUpMac(reason: string): Promise<void> {
    this.wantConnected = false;
    if (this.session?.settings.macKillSwitch && this.deps.backends.vless.isRunning()) {
      this.note(reason);
      await this.emit(
        'blocked',
        'VPN не отвечает. Kill Switch остаётся включён. Для возврата к обычной сети нажмите «Снять блокировку».',
      );
      return;
    }
    const hadFilter = this.session?.settings.macKillSwitch;
    const sandboxActive = this.macSandboxActive;
    const kind = this.activeKind;
    if (kind) {
      this.lastLogLines = this.deps.backends[kind].getLog().slice(-50);
      await this.deps.backends[kind].stop().catch(() => undefined);
    }
    this.session = null;
    this.activeKind = null;
    this.abort = null;
    this.note(reason);
    await this.emit(
      'error',
      (hadFilter
        ? 'Проверьте состояние Kill Switch в Sandbox. '
        : sandboxActive
          ? 'Правила Sandbox и запреты отключены. Возможен прямой доступ к сети. '
          : '') +
        'VPN остановился или перестал отвечать. Подключите его заново. macOS снова спросит пароль администратора.',
    );
  }

  private scheduleRetry(): void {
    const { backoffMs } = this.timing;
    const delay = backoffMs[Math.min(this.attempts, backoffMs.length - 1)];
    this.attempts++;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.retry(), delay);
    this.retryTimer.unref();
  }

  private retry(): Promise<void> {
    return this.serial(async () => {
      const session = this.session;
      if (this.phase !== 'reconnecting' || !session || this.closed) return;
      const backend = this.deps.backends[engineKind(session.profile)];
      const controller = new AbortController();
      this.abort = controller;
      try {
        await backend.stop().catch(() => undefined);
        await this.followStoreInSession().catch(() => false);
        await this.startBackend(backend, session.profile, session.settings, controller.signal);
        this.attempts = 0;
        this.watch();
        await this.emit('on', this.connectedDetail(session.profile, session.settings));
      } catch (error) {
        if (controller.signal.aborted || this.phase !== 'reconnecting') return;
        this.lastLogLines = backend.getLog().slice(-50);
        const message = error instanceof Error ? error.message : 'Не удалось подключиться.';
        await this.emit('reconnecting', `${message} Повторяем с нарастающей паузой.`);
        this.scheduleRetry();
      }
    });
  }

  /**
   * Called after the computer woke up or the network changed. Waiting for the watchdog would take minutes: check the
   * kill-switch rules and the tunnel now, and bring a broken connection back without sitting out the backoff.
   */
  recheck(reason: string): Promise<void> {
    return this.serial(async () => {
      if (this.closed || !this.deps.supported) return;
      this.note(`Проверка после события «${reason}»: состояние ${this.phase}.`);
      const moved = await this.followStoreInSession().catch(() => false);
      await this.restoreRules(reason).catch(() => undefined);
      const session = this.session;
      if (this.phase === 'on' && session && moved) {
        this.beginReconnect('Путь программы Microsoft Store изменился, перезапускаем движок с новым путём…');
      } else if (this.phase === 'on' && session) {
        if (this.deps.macos && session.settings.ciscoApps?.length && !(await this.checkMacCisco(session))) return;
        const backend = this.deps.backends[engineKind(session.profile)];
        const alive = backend.isRunning() && (await backend.probe().catch(() => false));
        if (this.phase !== 'on' || session !== this.session) return;
        if (alive) this.failures = 0;
        else this.beginReconnect(`После события «${reason}» туннель не отвечает, переподключаем…`);
      } else if (this.phase === 'reconnecting' && session) {
        this.note('Повторяем подключение сразу, не дожидаясь паузы.');
        this.stopTimers();
        this.attempts = 0;
        this.retryTimer = setTimeout(() => void this.retry(), 0);
        this.retryTimer.unref();
      } else if ((this.phase === 'blocked' || this.phase === 'error') && this.wantConnected && !this.deps.macos) {
        this.note('Подключение не удалось раньше, пробуем снова.');
        await this.startConnection();
      }
    });
  }

  /** Rules of the kill switch can vanish while the app runs (a firewall reset, an antivirus): put them back. */
  private async restoreRules(reason: string): Promise<void> {
    const killSwitch = this.deps.killSwitch;
    const settings = this.session?.settings ?? (await this.deps.readSettings());
    const programs = protectedPrograms(settings);
    if (!programs.length || !killSwitch || (await killSwitch.isActive().catch(() => false))) return;
    this.note(`Правила kill switch пропали (после «${reason}»), создаём заново.`);
    await killSwitch.apply(programs, this.session ? tunnelAddresses(this.session.profile) : [], {
      strictDns: !!this.session && strictDnsOf(settings),
    });
    this.killSwitchHeld = true;
    if (!this.session && this.phase === 'error') await this.emit('blocked', BLOCKED_DETAIL);
  }

  // The DNS Client is shared by every Windows application. Only per-program blocks survive an intentional stop.
  private async restoreSystemDns(): Promise<string> {
    try {
      await this.deps.killSwitch?.clearDns();
      return '';
    } catch {
      const detail = 'Не удалось снять блокировку DNS Windows. Перезапустите приложение с правами администратора.';
      this.note(detail);
      return detail;
    }
  }

  private async stopFailed(): Promise<VpnResult> {
    await this.emit('on', 'Служба VPN ещё работает. Повторите отключение.');
    return fail(this.detail);
  }

  disconnect(unblock = false): Promise<VpnResult> {
    // Not queued behind connect(): aborting a connection in progress must work.
    this.wantConnected = false;
    this.abort?.abort();
    this.stopTimers();
    return this.serial(() => this.stopConnection(unblock));
  }

  private async stopConnection(unblock: boolean): Promise<VpnResult> {
    if (unblock && this.needsMacRecovery()) {
      if (!(await this.deps.macFilter?.release()) || this.needsMacRecovery())
        return fail('Фильтр не снят. Проверьте, завершилась ли служба VPN, и повторите.');
      await this.emit('off', '');
      return this.result();
    }
    if (this.phase === 'off') return this.result();
    this.stopTimers();
    if (unblock && this.phase === 'blocked' && this.killSwitchHeld) {
      const settings = await this.deps.readSettings();
      if (protectedPrograms(settings).length) {
        return this.editApps((s) => ({ ...s, selectedApps: [] }));
      }
      // Rules can survive a lost preferences file. Keep a recovery path.
      await this.releaseKillSwitch();
    }
    const kind = this.activeKind;
    await this.emit('stopping', 'Отключаем…');
    const dnsError = this.killSwitchHeld ? await this.restoreSystemDns() : '';
    this.offExit?.();
    this.offExit = null;
    await this.removeTunAllowance().catch(() => undefined);
    if (kind) {
      this.lastLogLines = this.deps.backends[kind].getLog().slice(-50);
      await this.deps.backends[kind].stop().catch(() => undefined);
      if (this.deps.backends[kind].isRunning()) return this.stopFailed();
    }
    await this.deps.firewall?.clear().catch(() => undefined);
    this.activeKind = null;
    this.abort = null;
    this.session = null;
    // Disconnect keeps protection. Only the separate unblock command removes the selection.
    if (this.killSwitchHeld) {
      await this.emit('blocked', dnsError || BLOCKED_DETAIL);
      if (dnsError) return fail(dnsError);
      return this.result();
    }
    await this.emit('off', '');
    return this.result();
  }

  /** Hung shutdown: kills the engine processes at once. The kill-switch rules stay, as in an orderly exit. */
  killNow(): void {
    for (const backend of Object.values(this.deps.backends)) backend.killNow?.();
  }

  /** Stops everything at application exit. The kill-switch rules stay: closing the app is not a disconnect. */
  async close(): Promise<void> {
    this.closed = true;
    if (!this.deps.supported) return;
    this.abort?.abort();
    this.stopTimers();
    await this.serial(async () => {
      this.offExit?.();
      this.isolation.stop();
      if (this.killSwitchHeld) await this.restoreSystemDns();
      await this.removeTunAllowance().catch(() => undefined);
      for (const backend of Object.values(this.deps.backends)) {
        await backend.stop().catch(() => undefined);
        await backend.cleanup().catch(() => undefined);
        await backend.dispose().catch(() => undefined);
      }
      await this.deps.firewall?.clear().catch(() => undefined);
      this.phase = 'off';
    });
  }

  private async update(change: (settings: VpnSettings) => VpnSettings): Promise<void> {
    await this.deps.writeSettings(change(await this.deps.readSettings()));
  }
}
