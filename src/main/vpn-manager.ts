import type {
  VpnAppList,
  VpnPhase,
  VpnProfileInfo,
  VpnProfileKind,
  VpnResult,
  VpnRoutingMode,
  VpnSettings,
  VpnState,
} from '../shared/contracts';
import { normalizeAppPath, appKey, isRoutingMode, withApp, withoutApp } from '../shared/vpn';
import { TUN_ADDRESS } from '../vpn/singbox-config';
import type { StoredProfile, ImportResult } from './vpn-store';

export interface VpnRules {
  bypassApps: readonly string[];
  blockedApps: readonly string[];
  routingMode: VpnRoutingMode;
  selectedApps: readonly string[];
}

/** One way to run a profile (sing-box for VLESS, the AmneziaWG tunnel service for AWG). */
export interface VpnBackend {
  /** Whether the engine files are installed (see scripts/fetch-engines). */
  isInstalled(): Promise<boolean>;
  /** Starts the tunnel; resolves when it is up. Rejects with a user-readable Russian message. */
  start(profile: StoredProfile, rules: VpnRules, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  isRunning(): boolean;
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
  apply(programs: readonly string[], tunnelAddresses: readonly string[]): Promise<void>;
  clear(): Promise<void>;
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
  remove(id: string): Promise<boolean>;
}

export interface VpnManagerDeps {
  /** False outside Windows. */
  supported: boolean;
  readSettings(): Promise<VpnSettings>;
  writeSettings(settings: VpnSettings): Promise<void>;
  profiles: VpnProfiles;
  backends: Record<VpnProfileKind, VpnBackend>;
  firewall?: VpnFirewallLike;
  killSwitch?: VpnKillSwitchLike;
  timing?: VpnTiming;
  /** Shows the file dialog for a program; null when the user cancelled. */
  pickProgram(): Promise<string | null>;
  /** Shows the file dialog for a .conf; null when the user cancelled. */
  pickConfigFile(): Promise<{ text: string; name: string } | null>;
  onState(state: VpnState): void;
}

const fail = (message: string): VpnResult => ({ ok: false, message });

const BLOCKED_DETAIL = 'Интернет для выбранных программ заблокирован: VPN не подключён.';
const CAN_CHANGE: readonly VpnPhase[] = ['off', 'error'];
const LISTS: readonly VpnAppList[] = ['bypass', 'blocked', 'selected'];
const LIST_FIELD = { bypass: 'bypassApps', blocked: 'blockedApps', selected: 'selectedApps' } as const;

/** The programs that must have no network outside the tunnel (only in `selected` mode, and only if the user wants it). */
const protectedPrograms = (settings: VpnSettings): readonly string[] =>
  settings.killSwitch && settings.routingMode === 'selected' ? settings.selectedApps : [];

/** The tunnel's own addresses: the kill switch lets a program out only from one of them. */
const tunnelAddresses = (profile: StoredProfile): readonly string[] =>
  profile.kind === 'vless' ? TUN_ADDRESS : profile.awg.addresses;

/** AmneziaWG has no per-program routing; the program lists only matter to the kill switch there. */
const rulesFor = (profile: StoredProfile, settings: VpnSettings): VpnRules =>
  profile.kind === 'vless'
    ? {
        bypassApps: settings.bypassApps,
        blockedApps: settings.blockedApps,
        routingMode: settings.routingMode,
        selectedApps: settings.selectedApps,
      }
    : { bypassApps: [], blockedApps: [], routingMode: 'all', selectedApps: [] };

/**
 * State machine of the experimental VPN. Commands are serialised and every failure is mapped to a short Russian
 * message. A failed first connection leaves the system as it was (engine stopped, rules removed). After the VPN has
 * been up, losing it is not a failure to clean up after: the watchdog reconnects with a growing delay and the
 * kill-switch rules stay until the user disconnects.
 */
export class VpnManager {
  private phase: VpnPhase = 'off';
  private detail = '';
  private abort: AbortController | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private activeKind: VpnProfileKind | null = null;
  private offExit: (() => void) | null = null;
  private closed = false;
  /** The profile and settings of the running connection, reused by reconnects. */
  private session: { profile: StoredProfile; settings: VpnSettings } | null = null;
  private killSwitchHeld = false;
  private watchTimer: NodeJS.Timeout | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private failures = 0;
  private attempts = 0;
  private probing = false;
  private readonly timing: VpnTiming;

  constructor(private readonly deps: VpnManagerDeps) {
    this.timing = deps.timing ?? DEFAULT_VPN_TIMING;
  }

  /**
   * Removes leftovers of a previous run (a crash can leave a tunnel service or firewall rules behind), except the
   * kill-switch rules: they are the point of surviving a crash. Their presence puts the VPN into `blocked`.
   */
  async initialize(): Promise<void> {
    if (!this.deps.supported) return;
    await this.deps.firewall?.clear().catch(() => undefined);
    for (const backend of Object.values(this.deps.backends)) await backend.cleanup().catch(() => undefined);
    if (await this.deps.killSwitch?.isActive().catch(() => false)) {
      this.killSwitchHeld = true;
      await this.emit('blocked', BLOCKED_DETAIL);
    }
  }

  async getState(): Promise<VpnState> {
    const settings = await this.deps.readSettings();
    const profiles = await this.deps.profiles.list();
    const active = profiles.find((profile) => profile.id === settings.activeProfileId) ?? null;
    const backend = active ? this.deps.backends[active.kind] : this.deps.backends.vless;
    const kind = this.activeKind ?? active?.kind ?? 'vless';
    return {
      phase: this.phase,
      detail: this.detail,
      supported: this.deps.supported,
      engineInstalled: this.deps.supported ? await (this.deps.backends[kind] ?? backend).isInstalled() : false,
      killSwitchActive: this.killSwitchHeld,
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
      if (!enabled && !CAN_CHANGE.includes(this.phase)) return fail('Сначала отключите VPN.');
      await this.update((settings) => ({ ...settings, experimental: enabled }));
      return this.result();
    });
  }

  importProfile(text: string, nameHint?: string): Promise<VpnResult> {
    return this.serial(async () => {
      if (typeof text !== 'string') return fail('Некорректные данные профиля.');
      const imported = await this.deps.profiles.import(text, nameHint);
      if (!imported.ok) return fail(imported.message);
      const settings = await this.deps.readSettings();
      // The first profile becomes the active one.
      if (!settings.activeProfileId) await this.update((s) => ({ ...s, activeProfileId: imported.info.id }));
      return this.result();
    });
  }

  importProfileFile(): Promise<VpnResult> {
    return this.serial(async () => {
      const picked = await this.deps.pickConfigFile();
      if (!picked) return fail('');
      const imported = await this.deps.profiles.import(picked.text, picked.name);
      if (!imported.ok) return fail(imported.message);
      const settings = await this.deps.readSettings();
      if (!settings.activeProfileId) await this.update((s) => ({ ...s, activeProfileId: imported.info.id }));
      return this.result();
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

  addApp(list: VpnAppList): Promise<VpnResult> {
    return this.serial(async () => {
      if (!LISTS.includes(list)) return fail('Неизвестный список.');
      const picked = await this.deps.pickProgram();
      if (!picked) return fail('');
      const checked = normalizeAppPath(picked);
      if (!checked.ok) return fail(checked.message);
      // A program is in one list only: the new choice replaces the old one.
      await this.update((s) => {
        const next = { ...s };
        for (const name of LISTS)
          next[LIST_FIELD[name]] =
            name === list ? withApp(s[LIST_FIELD[name]], checked.path) : withoutApp(s[LIST_FIELD[name]], checked.path);
        return next;
      });
      this.noteRulesChanged();
      return this.result();
    });
  }

  removeApp(list: VpnAppList, path: string): Promise<VpnResult> {
    return this.serial(async () => {
      if (!LISTS.includes(list)) return fail('Неизвестный список.');
      const key = typeof path === 'string' ? appKey(path) : '';
      const field = LIST_FIELD[list];
      await this.update((s) => ({ ...s, [field]: s[field].filter((item) => appKey(item) !== key) }));
      this.noteRulesChanged();
      return this.result();
    });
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
      await this.update((s) => ({ ...s, routingMode: mode }));
      this.noteRulesChanged();
      return this.result();
    });
  }

  setKillSwitch(enabled: boolean): Promise<VpnResult> {
    return this.serial(async () => {
      if (typeof enabled !== 'boolean') return fail('Некорректное значение.');
      await this.update((s) => ({ ...s, killSwitch: enabled }));
      this.noteRulesChanged();
      return this.result();
    });
  }

  /** While connected, edited rules apply only after a reconnect; say so instead of pretending. */
  private noteRulesChanged(): void {
    if (this.phase === 'on') {
      this.detail = 'Настройки изменены: переподключите VPN, чтобы они заработали.';
      void this.getState().then((state) => !this.closed && this.deps.onState(state));
    }
  }

  connect(): Promise<VpnResult> {
    return this.serial(async () => {
      if (this.phase !== 'off' && this.phase !== 'error' && this.phase !== 'blocked')
        return fail('VPN уже подключён или меняет состояние.');
      if (!this.deps.supported) return fail('VPN доступен только в Windows.');
      const settings = await this.deps.readSettings();
      if (!settings.experimental) return fail('Включите экспериментальный режим.');
      const profile = settings.activeProfileId ? await this.deps.profiles.get(settings.activeProfileId) : null;
      if (!profile) return fail('Выберите профиль.');
      if (settings.routingMode === 'selected' && !settings.selectedApps.length)
        return fail('Добавьте программы, которые должны работать через VPN.');
      const backend = this.deps.backends[profile.kind];
      if (!(await backend.isInstalled())) return fail('Движок VPN не установлен.');

      // Rules of an earlier run stay in force while we try again: a failed retry leaves the programs blocked.
      const resumed = this.phase === 'blocked';
      const controller = new AbortController();
      this.abort = controller;
      this.activeKind = profile.kind;
      this.attempts = 0;
      await this.emit('starting', 'Подключаем…');
      const useFirewall = settings.blockWithFirewall && settings.blockedApps.length > 0;
      try {
        const programs = protectedPrograms(settings);
        // Before the engine starts, so no program gets through while the tunnel is being set up.
        if (programs.length) {
          await this.deps.killSwitch?.apply(programs, tunnelAddresses(profile));
          this.killSwitchHeld = true;
        } else if (this.killSwitchHeld) await this.releaseKillSwitch();
        if (useFirewall) await this.deps.firewall?.apply(settings.blockedApps);
        await this.startBackend(backend, profile, settings, controller.signal);
        this.session = { profile, settings };
        this.watch();
        await this.emit('on', this.connectedDetail(profile, settings));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Не удалось подключиться.';
        this.lastLogLines = backend.getLog().slice(-50);
        await backend.stop().catch(() => undefined);
        await this.deps.firewall?.clear().catch(() => undefined);
        this.activeKind = null;
        this.abort = null;
        this.session = null;
        // The first connection never worked, so the programs get their network back; a retry after a restart does not.
        if (!resumed && this.killSwitchHeld) await this.releaseKillSwitch().catch(() => undefined);
        await (this.killSwitchHeld
          ? this.emit('blocked', `${message} ${BLOCKED_DETAIL}`)
          : this.emit('error', message));
      }
      return this.result();
    });
  }

  private connectedDetail(profile: StoredProfile, settings: VpnSettings): string {
    if (profile.kind === 'awg' && settings.routingMode === 'selected')
      return 'Подключено. С AmneziaWG весь трафик идёт через туннель; список программ нужен только kill switch.';
    if (profile.kind === 'awg' && (settings.bypassApps.length || settings.blockedApps.length))
      return 'Подключено. Списки программ с AmneziaWG не применяются.';
    return 'Подключено.';
  }

  private async startBackend(
    backend: VpnBackend,
    profile: StoredProfile,
    settings: VpnSettings,
    signal: AbortSignal,
  ): Promise<void> {
    await backend.start(profile, rulesFor(profile, settings), signal);
    if (signal.aborted) throw new Error('Подключение отменено.');
    this.offExit?.();
    this.offExit = backend.onExit(() => void this.onBackendExit(backend, profile.kind));
  }

  private async releaseKillSwitch(): Promise<void> {
    await this.deps.killSwitch?.clear();
    this.killSwitchHeld = false;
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

  private async tick(): Promise<void> {
    const session = this.session;
    if (this.phase !== 'on' || this.probing || !session) return;
    this.probing = true;
    const ok = await this.deps.backends[session.profile.kind].probe().catch(() => false);
    this.probing = false;
    if (this.phase !== 'on') return;
    this.failures = ok ? 0 : this.failures + 1;
    if (this.failures >= this.timing.probeFailures) this.beginReconnect('Туннель не отвечает, переподключаем…');
  }

  private stopTimers(): void {
    clearInterval(this.watchTimer);
    clearTimeout(this.retryTimer);
    this.watchTimer = undefined;
    this.retryTimer = undefined;
  }

  /** Not queued: it only flips the phase and arms a timer. Rules and engine files are left as they are. */
  private beginReconnect(reason: string): void {
    if (this.closed) return;
    this.stopTimers();
    this.offExit?.();
    this.offExit = null;
    void this.emit('reconnecting', reason);
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    const { backoffMs } = this.timing;
    const delay = backoffMs[Math.min(this.attempts, backoffMs.length - 1)];
    this.attempts++;
    this.retryTimer = setTimeout(() => void this.retry(), delay);
    this.retryTimer.unref();
  }

  private retry(): Promise<void> {
    return this.serial(async () => {
      const session = this.session;
      if (this.phase !== 'reconnecting' || !session || this.closed) return;
      const backend = this.deps.backends[session.profile.kind];
      const controller = new AbortController();
      this.abort = controller;
      try {
        await backend.stop().catch(() => undefined);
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

  disconnect(): Promise<VpnResult> {
    // Not queued behind connect(): aborting a connection in progress must work.
    this.abort?.abort();
    this.stopTimers();
    return this.serial(async () => {
      if (this.phase === 'off') return this.result();
      this.stopTimers();
      const kind = this.activeKind;
      await this.emit('stopping', 'Отключаем…');
      this.offExit?.();
      this.offExit = null;
      if (kind) {
        this.lastLogLines = this.deps.backends[kind].getLog().slice(-50);
        await this.deps.backends[kind].stop().catch(() => undefined);
      }
      await this.deps.firewall?.clear().catch(() => undefined);
      this.activeKind = null;
      this.abort = null;
      this.session = null;
      // The only place the kill switch is lifted on purpose. If that fails the programs stay blocked, and we say so.
      if (this.killSwitchHeld) {
        try {
          await this.releaseKillSwitch();
        } catch {
          await this.emit(
            'blocked',
            'Не удалось снять блокировку брандмауэра. Повторите попытку или снимите её вручную (docs/vpn.md).',
          );
          return this.result();
        }
      }
      await this.emit('off', '');
      return this.result();
    });
  }

  /** Stops everything at application exit. The kill-switch rules stay: closing the app is not a disconnect. */
  async close(): Promise<void> {
    this.closed = true;
    this.abort?.abort();
    this.stopTimers();
    await this.serial(async () => {
      this.offExit?.();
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
