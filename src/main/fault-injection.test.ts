import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { buildServicePlan, type ServicePlan } from '../shared/service-plan';
import { defaultSettings } from '../shared/settings';
import type { InspectionReport, ProbeReport, VpnSettings, VpnState, ZapretState } from '../shared/contracts';
import { appKey, defaultVpnSettings } from '../shared/vpn';
import { parseVlessLink } from '../vpn/vless';
import { ZapretOrchestrator, type EngineController } from './orchestrator';
import { VpnManager, type VpnBackend } from './vpn-manager';
import type { StoredProfile } from './vpn-store';

/**
 * Random sequences of events on fakes: engine crashes, sleep, network changes, user clicks, PowerShell errors, an app
 * restart. After every step the world must satisfy the invariants below; a failure prints the seed and the steps.
 */

/** Small seeded generator (mulberry32): a failing seed replays exactly. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(next: () => number, list: readonly T[]): T => list[Math.floor(next() * list.length)];

const UUID = '3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f';
const parsed = parseVlessLink(`vless://${UUID}@vpn.example.com:443?security=tls&sni=vpn.example.com`);
if (!parsed.ok) throw new Error('fixture');
const profile: StoredProfile = {
  kind: 'vless',
  info: { id: 'vpn-vless000001', name: 'p', kind: 'vless', endpoint: 'x:1', summary: '' },
  vless: parsed.value,
  source: '',
};
const APPS = ['C:\\Apps\\A.exe', 'C:\\Apps\\B.exe', 'C:\\Apps\\C.exe'];

/** Windows as the manager sees it: a firewall that can fail, one tunnel engine, a tunnel that can stop carrying. */
class World {
  rules = new Set<string>();
  psFailures = 0;
  engineRunning = false;
  orphan = false;
  /** Incremented when the app dies: a manager of an earlier generation is a dead process and can touch nothing. */
  generation = 0;
  tunnelUp = true;
  violations: string[] = [];
  private exits = new Set<() => void>();
  settings: VpnSettings = {
    ...defaultVpnSettings(),
    experimental: true,
    activeProfileId: profile.info.id,
    routingMode: 'selected',
    killSwitch: true,
    selectedApps: [],
  };

  private firewallCall(): void {
    if (this.psFailures > 0) {
      this.psFailures--;
      throw new Error('PowerShell: ошибка');
    }
  }
  killSwitch = {
    clearDns: async () => undefined,
    requestClose: async () => undefined,
    apply: async (programs: readonly string[]) => {
      this.firewallCall();
      this.rules = new Set(programs.map(appKey));
    },
    clear: async () => {
      this.firewallCall();
      this.rules.clear();
    },
    isActive: async () => {
      this.firewallCall();
      return this.rules.size > 0;
    },
  };
  backend: VpnBackend = {
    isInstalled: async () => true,
    start: async () => {
      if (this.engineRunning && !this.orphan) this.violations.push('второй экземпляр sing-box');
      if (this.orphan) this.engineRunning = false;
      this.orphan = false;
      if (this.failStart) throw new Error('сервер недоступен');
      this.engineRunning = true;
    },
    stop: async () => {
      this.engineRunning = false;
      this.orphan = false;
    },
    isRunning: () => this.engineRunning,
    probe: async () => this.engineRunning && this.tunnelUp,
    onExit: (listener) => {
      this.exits.add(listener);
      return () => this.exits.delete(listener);
    },
    getLog: () => [],
    cleanup: async () => undefined,
    dispose: async () => undefined,
  };
  failStart = false;
  crash(): void {
    this.engineRunning = false;
    for (const listener of [...this.exits]) listener();
  }
  /** The application dies: its engine keeps running until the next start reaps it. */
  appCrash(): void {
    this.generation++;
    this.exits.clear();
    this.orphan = this.engineRunning;
  }
  carries(): boolean {
    return this.engineRunning && this.tunnelUp && !this.orphan;
  }
}

/** The same world seen by one process: after the app crashed its timers must not keep acting. */
function forGeneration(world: World, generation: number): Pick<World, 'backend' | 'killSwitch'> {
  const dead = () => world.generation !== generation;
  const wrap = <T extends object>(target: T, silent: Partial<Record<keyof T, unknown>>): T =>
    new Proxy(target, {
      get(object, key: string | symbol) {
        const value = Reflect.get(object, key) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) =>
          dead()
            ? Promise.resolve(silent[key as keyof T] ?? undefined)
            : (value as (...a: unknown[]) => unknown)(...args);
      },
    });
  return {
    backend: wrap(world.backend, { probe: false, isRunning: false, onExit: () => undefined, getLog: [] }),
    killSwitch: wrap(world.killSwitch, { isActive: false }),
  };
}

function createManager(world: World, states: VpnState[]): VpnManager {
  const view = forGeneration(world, world.generation);
  return new VpnManager({
    supported: true,
    readSettings: async () => structuredClone(world.settings),
    writeSettings: async (next) => {
      world.settings = structuredClone(next);
    },
    profiles: {
      list: async () => [profile.info],
      get: async (id) => (id === profile.info.id ? profile : null),
      import: async () => ({ ok: false, message: 'нет' }),
      refreshSubscription: async () => ({ ok: false, message: 'нет' }),
      remove: async () => false,
    },
    backends: { vless: view.backend, awg: view.backend },
    killSwitch: view.killSwitch,
    firewall: { apply: async () => undefined, clear: async () => undefined },
    timing: { probeIntervalMs: 1000, probeFailures: 2, backoffMs: [100, 200, 400] },
    pickProgram: async () => null,
    pickConfigFile: async () => null,
    onState: (state) => states.push(state),
    fileExists: () => true,
  });
}

const protectedApps = (settings: VpnSettings): string[] =>
  settings.killSwitch && settings.routingMode === 'selected' ? settings.selectedApps.map(appKey) : [];

function vpnInvariants(world: World, manager: VpnManager, states: VpnState[]): Promise<string[]> {
  return (async () => {
    const problems = [...world.violations];
    const state = await manager.getState();
    const last = states.at(-1);
    const phase = state.phase;
    // 1. A selected program has no direct internet unless its traffic goes through the working tunnel.
    //    An error that the user can see ("not protected") is not silent; it must not be the state of a healthy app.
    for (const file of protectedApps(world.settings))
      if (!world.rules.has(file) && !world.carries() && phase !== 'error')
        problems.push(`${file} выходит в интернет напрямую (состояние ${phase})`);
    // 2. Nothing is left behind after an explicit disconnect.
    if (phase === 'off' && (world.rules.size || (world.engineRunning && !world.orphan)))
      problems.push(`состояние off, но правил ${world.rules.size}, движок ${world.engineRunning}`);
    // 3. The UI tells the truth.
    if (phase === 'on' && !(world.engineRunning && world.tunnelUp)) problems.push('on, но туннель не работает');
    // An engine orphaned by a crash of the app lives until the next start reaps it (documented in vpn-process.ts).
    if ((phase === 'blocked' || phase === 'error') && world.engineRunning && !world.orphan)
      problems.push(`${phase}, но движок работает`);
    if (last && last.phase !== phase) problems.push(`интерфейс показывает ${last.phase}, менеджер ${phase}`);
    if (phase !== 'error' && state.killSwitchActive !== world.rules.size > 0)
      problems.push(`killSwitchActive=${state.killSwitchActive}, правил ${world.rules.size}`);
    return problems;
  })();
}

type Step = { name: string; run: () => Promise<unknown> };

describe('fault injection: VPN, Sandbox and kill switch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const SEEDS = Number(process.env.FKB_FUZZ_SEEDS ?? 150);
  const STEPS = 40;

  for (let seed = Number(process.env.FKB_FUZZ_FROM ?? 1); seed <= SEEDS; seed++) {
    it(`seed ${seed}`, async () => {
      const next = random(seed);
      const world = new World();
      world.settings.selectedApps = next() < 0.6 ? [APPS[0]] : [];
      // The saved selection was protected by an earlier run of the app.
      if (protectedApps(world.settings).length) world.rules = new Set(protectedApps(world.settings));
      let states: VpnState[] = [];
      let manager = createManager(world, states);
      const trace: string[] = [];
      await manager.initialize();

      const actions: Step[] = [
        { name: 'подключить', run: () => manager.connect() },
        { name: 'отключить', run: () => manager.disconnect() },
        { name: 'снять блокировку', run: () => manager.disconnect(true) },
        { name: 'добавить программу', run: () => manager.addApp('selected', pick(next, APPS)) },
        { name: 'убрать программу', run: () => manager.removeApp('selected', pick(next, APPS)) },
        {
          name: 'применить sandbox',
          run: () =>
            manager.applySandbox(
              APPS.filter(() => next() < 0.5),
              () => true,
            ),
        },
        { name: 'падение движка', run: async () => world.crash() },
        { name: 'тихая смерть движка', run: async () => void (world.engineRunning = false) },
        { name: 'туннель не пропускает', run: async () => void (world.tunnelUp = false) },
        { name: 'туннель вернулся', run: async () => void (world.tunnelUp = true) },
        { name: 'сервер недоступен', run: async () => void (world.failStart = true) },
        { name: 'сервер вернулся', run: async () => void (world.failStart = false) },
        { name: 'ошибка PowerShell', run: async () => void (world.psFailures = 1 + Math.floor(next() * 3)) },
        {
          name: 'сон и пробуждение',
          run: async () => {
            await vi.advanceTimersByTimeAsync(60_000);
            if (next() < 0.5) world.engineRunning = false;
            await manager.recheck('пробуждение');
          },
        },
        { name: 'смена сети', run: () => manager.recheck('смена сети') },
        {
          name: 'перезапуск приложения после сбоя',
          run: async () => {
            world.appCrash();
            states = [];
            manager = createManager(world, states);
            await manager.initialize();
          },
        },
      ];

      for (let step = 0; step < STEPS; step++) {
        const action = pick(next, actions);
        trace.push(action.name);
        if (process.env.FKB_FUZZ_TRACE) console.log(`seed ${seed} step ${step + 1}: ${action.name}`);
        // Actions may wait for fake time (a tunnel being confirmed), so time runs while they are pending.
        let finished = false;
        const pending = action.run().then(
          () => void (finished = true),
          () => void (finished = true),
        );
        await vi.advanceTimersByTimeAsync(1);
        // Time runs until the action is done: it may be queued behind a tunnel that is being confirmed.
        for (let waited = 0; !finished && waited < 300; waited++) await vi.advanceTimersByTimeAsync(1000);
        await pending;
        await vi.advanceTimersByTimeAsync(25_000);
        // Faults heal, then the world must be in a consistent state.
        world.psFailures = 0;
        await vi.advanceTimersByTimeAsync(25_000);
        const problems = await vpnInvariants(world, manager, states);
        if (problems.length)
          throw new Error(`seed ${seed}, шаг ${step + 1}: ${problems.join('; ')}\n${trace.join(' → ')}`);
      }
      await manager.close();
    });
  }
});

/** The Windows side of zapret: one winws2 at most, a network that can be open, blocked or gone. */
class ZapretWorld {
  running = false;
  orphan = false;
  generation = 0;
  net: 'ok' | 'blocked' | 'offline' = 'ok';
  failStart = false;
  violations: string[] = [];
  prefs = { enabled: true, lastStrategy: null as string | null };
  private listeners = new Set<(code: number | null) => void>();

  engineFor(generation: number): EngineController {
    const dead = () => this.generation !== generation;
    return {
      start: async () => {
        if (dead()) throw new Error('процесс приложения завершён');
        if (this.running && !this.orphan) this.violations.push('второй экземпляр winws2');
        // The start ends an orphan of a crashed run first (reapOrphanImage).
        if (this.orphan) this.running = false;
        this.orphan = false;
        if (this.failStart) throw new Error('winws2 не запустился');
        this.running = true;
      },
      stop: async () => {
        if (dead()) return;
        this.running = false;
        this.orphan = false;
      },
      dispose: async () => {
        if (!dead()) this.running = false;
      },
      isRunning: () => !dead() && this.running,
      onExit: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
    };
  }
  crash(): void {
    this.running = false;
    for (const listener of [...this.listeners]) listener(1);
  }
  appCrash(): void {
    this.generation++;
    this.listeners.clear();
    this.orphan = this.running;
  }
}

const bundle: InspectionReport = {
  installation: { root: '/b', winws2Path: '/b/winws2.exe', luaFiles: [], source: 'bundled' },
  checks: [],
  status: 'ready',
  luaInitArgs: ['--lua-init=a', '--lua-init=b'],
  checkedAt: '2026-01-01T00:00:00.000Z',
};

function createOrchestrator(world: ZapretWorld, states: ZapretState[]): ZapretOrchestrator {
  const engine = world.engineFor(world.generation);
  return new ZapretOrchestrator({
    inspect: async () => bundle,
    loadPlan: async (): Promise<ServicePlan> => buildServicePlan(defaultSettings()),
    strategies: () => [
      { id: 'a', name: 'A', args: [] },
      { id: 'b', name: 'B', args: [] },
    ],
    probe: async (): Promise<ProbeReport> => ({
      ok: world.net === 'ok' && engine.isRunning(),
      score: 0,
      offline: world.net === 'offline',
      summary: world.net,
      results: [],
    }),
    engine,
    readPreferences: async () => ({ ...world.prefs }),
    writePreferences: async (value) => {
      world.prefs = { enabled: value.enabled, lastStrategy: value.lastStrategy };
    },
    onState: (state) => states.push(state),
    log: () => undefined,
    autoSettleMs: 0,
  });
}

describe('fault injection: zapret', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const SEEDS = Number(process.env.FKB_FUZZ_SEEDS ?? 150);

  for (let seed = Number(process.env.FKB_FUZZ_FROM ?? 1); seed <= SEEDS; seed++) {
    it(`seed ${seed}`, async () => {
      const next = random(seed * 7919);
      const world = new ZapretWorld();
      world.prefs.enabled = next() < 0.7;
      let states: ZapretState[] = [];
      let orchestrator = createOrchestrator(world, states);
      let wantOn = world.prefs.enabled;
      const trace: string[] = [];
      await orchestrator.initialize();

      const actions: Step[] = [
        {
          name: 'включить',
          run: () => {
            wantOn = true;
            return orchestrator.setEnabled(true);
          },
        },
        {
          name: 'выключить',
          run: () => {
            wantOn = false;
            return orchestrator.setEnabled(false);
          },
        },
        { name: 'перезапуск', run: () => orchestrator.restart().then(() => void (wantOn = true)) },
        { name: 'падение winws2', run: async () => world.crash() },
        { name: 'сеть открыта', run: async () => void (world.net = 'ok') },
        { name: 'сеть блокирует', run: async () => void (world.net = 'blocked') },
        { name: 'сети нет', run: async () => void (world.net = 'offline') },
        { name: 'winws2 не стартует', run: async () => void (world.failStart = true) },
        { name: 'winws2 стартует', run: async () => void (world.failStart = false) },
        {
          name: 'сон и пробуждение',
          run: async () => {
            await vi.advanceTimersByTimeAsync(60_000);
            if (next() < 0.5) world.crash();
            await orchestrator.recheck('пробуждение', false);
          },
        },
        { name: 'смена сети', run: () => orchestrator.recheck('смена сети', true) },
        {
          name: 'перезапуск приложения после сбоя',
          run: async () => {
            world.appCrash();
            states = [];
            orchestrator = createOrchestrator(world, states);
            await orchestrator.initialize();
          },
        },
      ];

      for (let step = 0; step < 40; step++) {
        const action = pick(next, actions);
        trace.push(action.name);
        let finished = false;
        const pending = Promise.resolve(action.run()).then(
          () => void (finished = true),
          () => void (finished = true),
        );
        await vi.advanceTimersByTimeAsync(1);
        for (let waited = 0; !finished && waited < 300; waited++) await vi.advanceTimersByTimeAsync(1000);
        await pending;
        await vi.advanceTimersByTimeAsync(30_000);

        const { phase } = orchestrator.getState();
        const problems = [...world.violations];
        const alive = world.running && !world.orphan;
        if (phase === 'on' && !alive) problems.push('on, но winws2 не работает');
        if ((phase === 'off' || phase === 'error') && alive) problems.push(`${phase}, но winws2 работает`);
        if (alive && phase !== 'on') problems.push(`winws2 работает, интерфейс показывает ${phase}`);
        if (!wantOn && phase !== 'off') problems.push(`пользователь выключил защиту, а состояние ${phase}`);
        const shown = states.at(-1)?.phase;
        if (shown && shown !== phase) problems.push(`интерфейс показывает ${shown}, оркестратор ${phase}`);
        if (problems.length)
          throw new Error(`seed ${seed}, шаг ${step + 1}: ${problems.join('; ')}\n${trace.join(' → ')}`);
      }
      await orchestrator.close();
    });
  }
});
