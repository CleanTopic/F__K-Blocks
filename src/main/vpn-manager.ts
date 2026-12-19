import type { VpnAppList, VpnPhase, VpnProfileKind, VpnResult, VpnSettings, VpnState } from '../shared/contracts';
import { normalizeAppPath, appKey, withApp, withoutApp } from '../shared/vpn';
import type { StoredProfile, ImportResult } from './vpn-store';
import type { VpnProfileInfo } from '../shared/contracts';

export interface VpnRules {
  bypassApps: readonly string[];
  blockedApps: readonly string[];
}

/** One way to run a profile (sing-box for VLESS, the AmneziaWG tunnel service for AWG). */
export interface VpnBackend {
  /** Whether the engine files are installed (see scripts/fetch-engines). */
  isInstalled(): Promise<boolean>;
  /** Starts the tunnel; resolves when it is up. Rejects with a user-readable Russian message. */
  start(profile: StoredProfile, rules: VpnRules, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  isRunning(): boolean;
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
  /** Shows the file dialog for a program; null when the user cancelled. */
  pickProgram(): Promise<string | null>;
  /** Shows the file dialog for a .conf; null when the user cancelled. */
  pickConfigFile(): Promise<{ text: string; name: string } | null>;
  onState(state: VpnState): void;
}

const fail = (message: string): VpnResult => ({ ok: false, message });

/**
 * State machine of the experimental VPN. Commands are serialised, every failure is mapped to a short Russian
 * message and leaves the system clean (engine stopped, firewall rules removed).
 */
export class VpnManager {
  private phase: VpnPhase = 'off';
  private detail = '';
  private abort: AbortController | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private activeKind: VpnProfileKind | null = null;
  private offExit: (() => void) | null = null;
  private closed = false;

  constructor(private readonly deps: VpnManagerDeps) {}

  /** Removes leftovers of a previous run (a crash can leave a tunnel service or firewall rules behind). */
  async initialize(): Promise<void> {
    if (!this.deps.supported) return;
    await this.deps.firewall?.clear().catch(() => undefined);
    for (const backend of Object.values(this.deps.backends)) await backend.cleanup().catch(() => undefined);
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
      if (!enabled && this.phase !== 'off' && this.phase !== 'error') return fail('Сначала отключите VPN.');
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
      if (settings.activeProfileId === id && this.phase !== 'off' && this.phase !== 'error')
        return fail('Сначала отключите VPN.');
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
      if (this.phase !== 'off' && this.phase !== 'error') return fail('Сначала отключите VPN.');
      if (!(await this.deps.profiles.get(id))) return fail('Профиль не найден.');
      await this.update((s) => ({ ...s, activeProfileId: id }));
      return this.result();
    });
  }

  addApp(list: VpnAppList): Promise<VpnResult> {
    return this.serial(async () => {
      if (list !== 'bypass' && list !== 'blocked') return fail('Неизвестный список.');
      const picked = await this.deps.pickProgram();
      if (!picked) return fail('');
      const checked = normalizeAppPath(picked);
      if (!checked.ok) return fail(checked.message);
      await this.update((s) => {
        // A program is in one list only: the new choice replaces the old one.
        const bypassApps =
          list === 'bypass' ? withApp(s.bypassApps, checked.path) : withoutApp(s.bypassApps, checked.path);
        const blockedApps =
          list === 'blocked' ? withApp(s.blockedApps, checked.path) : withoutApp(s.blockedApps, checked.path);
        return { ...s, bypassApps, blockedApps };
      });
      this.noteRulesChanged();
      return this.result();
    });
  }

  removeApp(list: VpnAppList, path: string): Promise<VpnResult> {
    return this.serial(async () => {
      if (list !== 'bypass' && list !== 'blocked') return fail('Неизвестный список.');
      const key = typeof path === 'string' ? appKey(path) : '';
      await this.update((s) => ({
        ...s,
        bypassApps: list === 'bypass' ? s.bypassApps.filter((item) => appKey(item) !== key) : s.bypassApps,
        blockedApps: list === 'blocked' ? s.blockedApps.filter((item) => appKey(item) !== key) : s.blockedApps,
      }));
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

  /** While connected, edited rules apply only after a reconnect; say so instead of pretending. */
  private noteRulesChanged(): void {
    if (this.phase === 'on') {
      this.detail = 'Списки программ изменены: переподключите VPN, чтобы они заработали.';
      void this.getState().then((state) => !this.closed && this.deps.onState(state));
    }
  }

  connect(): Promise<VpnResult> {
    return this.serial(async () => {
      if (this.phase === 'on' || this.phase === 'starting' || this.phase === 'stopping')
        return fail('VPN уже подключён или меняет состояние.');
      if (!this.deps.supported) return fail('VPN доступен только в Windows.');
      const settings = await this.deps.readSettings();
      if (!settings.experimental) return fail('Включите экспериментальный режим.');
      const profile = settings.activeProfileId ? await this.deps.profiles.get(settings.activeProfileId) : null;
      if (!profile) return fail('Выберите профиль.');
      const backend = this.deps.backends[profile.kind];
      if (!(await backend.isInstalled())) return fail('Движок VPN не установлен.');

      const controller = new AbortController();
      this.abort = controller;
      this.activeKind = profile.kind;
      await this.emit('starting', 'Подключаем…');
      const useFirewall = settings.blockWithFirewall && settings.blockedApps.length > 0;
      try {
        if (useFirewall) await this.deps.firewall?.apply(settings.blockedApps);
        await backend.start(
          profile,
          profile.kind === 'vless'
            ? { bypassApps: settings.bypassApps, blockedApps: settings.blockedApps }
            : { bypassApps: [], blockedApps: [] },
          controller.signal,
        );
        if (controller.signal.aborted) throw new Error('Подключение отменено.');
        this.offExit?.();
        this.offExit = backend.onExit(() => void this.onBackendExit(backend, profile.kind));
        await this.emit(
          'on',
          profile.kind === 'awg' && (settings.bypassApps.length || settings.blockedApps.length)
            ? 'Подключено. Списки программ с AmneziaWG не применяются.'
            : 'Подключено.',
        );
      } catch (error) {
        this.lastLogLines = backend.getLog().slice(-50);
        await backend.stop().catch(() => undefined);
        await this.deps.firewall?.clear().catch(() => undefined);
        this.activeKind = null;
        this.abort = null;
        await this.emit('error', error instanceof Error ? error.message : 'Не удалось подключиться.');
        return this.result();
      }
      return this.result();
    });
  }

  private async onBackendExit(backend: VpnBackend, kind: VpnProfileKind): Promise<void> {
    if (this.phase !== 'on' || this.activeKind !== kind) return;
    this.lastLogLines = backend.getLog().slice(-50);
    await this.deps.firewall?.clear().catch(() => undefined);
    this.activeKind = null;
    this.abort = null;
    await this.emit('error', 'VPN остановился сам. Подробности в журнале движка.');
  }

  disconnect(): Promise<VpnResult> {
    // Not queued behind connect(): aborting a connection in progress must work.
    this.abort?.abort();
    return this.serial(async () => {
      if (this.phase === 'off') return this.result();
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
      await this.emit('off', '');
      return this.result();
    });
  }

  /** Stops everything at application exit. */
  async close(): Promise<void> {
    this.closed = true;
    this.abort?.abort();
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
