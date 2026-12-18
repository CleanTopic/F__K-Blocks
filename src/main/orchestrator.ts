import type { InspectionReport, ProbeReport, ProbeResult, ZapretState } from '../shared/contracts';

export interface Strategy { id: string; name: string; args: string[] }
export interface EngineController {
  start(id: string, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  isRunning(): boolean;
  onExit(listener: (code: number | null) => void): () => void;
}
export interface OrchestratorDependencies {
  inspect(): Promise<InspectionReport>;
  strategies(report: InspectionReport): Strategy[];
  probe(signal: AbortSignal): Promise<ProbeReport>;
  engine: EngineController;
  readPreferences(): Promise<{ enabled: boolean; lastStrategy: string | null }>;
  writePreferences(value: { enabled: boolean; lastStrategy: string | null }): Promise<void>;
  onState?(state: ZapretState): void;
  timeoutMs?: number;
}

const initialState = (): ZapretState => ({ phase: 'off', enabled: false, detail: 'Ожидание запуска.', strategy: null, progress: null, report: null, results: [] });
const abortError = () => Object.assign(new Error('Операция отменена.'), { name: 'AbortError' });

/** Serializes all user and startup actions and owns the strategy/probe lifecycle. */
export class ZapretOrchestrator {
  private state = initialState();
  private controller: AbortController | null = null;
  private action: Promise<ZapretState> | null = null;
  private shuttingDown = false;
  private preferences = { enabled: true, lastStrategy: null as string | null };
  private readonly removeExitListener: () => void;
  constructor(private readonly deps: OrchestratorDependencies) {
    this.removeExitListener = deps.engine.onExit(() => {
      if (this.shuttingDown || this.state.phase === 'stopping' || this.state.phase === 'testing') return;
      if (this.state.phase === 'on') this.publish({ ...this.state, phase: 'error', enabled: false, detail: 'Движок неожиданно завершился. Повторите запуск.' });
    });
  }
  getState(): ZapretState { return structuredClone(this.state); }
  private publish(state: ZapretState): void { this.state = state; this.deps.onState?.(this.getState()); }
  async initialize(): Promise<ZapretState> {
    this.preferences = await this.deps.readPreferences().catch(() => ({ enabled: true, lastStrategy: null }));
    const report = await this.deps.inspect().catch(() => null);
    if (!report || report.status === 'failed' || report.status === 'not-found') {
      this.publish({ ...initialState(), phase: 'error', enabled: false, detail: 'Встроенный комплект не прошёл локальную проверку. Переустановите приложение.', report });
      return this.getState();
    }
    this.publish({ ...initialState(), phase: 'checking', detail: 'Локальная проверка завершена. Проверяется доступность сервисов.', report });
    if (this.preferences.enabled) return this.enable(true);
    this.publish({ ...this.state, phase: 'off', enabled: false, detail: 'Автоматический запуск отключён в прошлой сессии.' });
    return this.getState();
  }
  setEnabled(enabled: boolean): Promise<ZapretState> {
    if (enabled) return this.enable(false);
    return this.disable(true);
  }
  private enable(startup: boolean): Promise<ZapretState> {
    if (this.action) return this.action;
    if (this.state.phase === 'on' && this.deps.engine.isRunning()) return Promise.resolve(this.getState());
    if (this.shuttingDown) return Promise.resolve(this.getState());
    const action = this.runSelection(startup).finally(() => { if (this.action === action) this.action = null; });
    this.action = action;
    return action;
  }
  private async runSelection(startup: boolean): Promise<ZapretState> {
    const controller = new AbortController(); this.controller = controller;
    const timer = setTimeout(() => controller.abort(), this.deps.timeoutMs ?? 90_000);
    let active = false;
    try {
      const report = await this.deps.inspect();
      if (report.status === 'failed' || report.status === 'not-found' || report.luaInitArgs.length < 2) throw new Error('Встроенный комплект не прошёл локальную проверку.');
      this.publish({ ...this.state, phase: 'checking', enabled: false, report, detail: 'Проверяем готовность встроенного комплекта.' });
      const strategies = this.deps.strategies(report);
      if (!strategies.length) throw new Error('Для встроенного комплекта нет доступных стратегий.');
      const ordered = [...strategies];
      if (this.preferences.lastStrategy) ordered.sort((a, b) => Number(b.id === this.preferences.lastStrategy) - Number(a.id === this.preferences.lastStrategy));
      let lastReport: ProbeReport | null = null;
      for (let index = 0; index < ordered.length; index++) {
        if (controller.signal.aborted) throw abortError();
        const strategy = ordered[index];
        this.publish({ ...this.state, phase: 'testing', enabled: false, strategy: strategy.name, progress: { current: index + 1, total: ordered.length }, detail: `Проверяем стратегию ${index + 1} из ${ordered.length}.`, results: [] });
        try {
          await this.deps.engine.start(strategy.id, controller.signal);
          active = true;
          if (!this.deps.engine.isRunning()) throw new Error('Процесс движка завершился до проверки.');
          lastReport = await this.deps.probe(controller.signal);
          this.publish({ ...this.state, results: lastReport.results });
          if (controller.signal.aborted) throw abortError();
          if (lastReport.ok && this.deps.engine.isRunning()) {
            this.preferences = { enabled: true, lastStrategy: strategy.id };
            await this.deps.writePreferences(this.preferences);
            this.publish({ ...this.state, phase: 'on', enabled: true, detail: lastReport.summary, strategy: strategy.name, progress: null, results: lastReport.results });
            return this.getState();
          }
        } catch (error) {
          if (controller.signal.aborted || (error as Error)?.name === 'AbortError') throw abortError();
          // A strategy that cannot be confirmed is stopped before trying the next one.
        }
        if (active) { await this.deps.engine.stop(); active = false; }
      }
      throw new Error(lastReport?.offline ? 'Сеть недоступна: ни один сервис не подтвердил соединение.' : 'Доступность Discord и YouTube не подтверждена ни одной стратегией.');
    } catch (error) {
      if (active || this.deps.engine.isRunning()) await this.deps.engine.stop().catch(() => undefined);
      const cancelled = controller.signal.aborted || (error as Error)?.name === 'AbortError';
      this.publish({ ...this.state, phase: cancelled ? 'off' : 'error', enabled: false, progress: null, detail: cancelled ? 'Подбор отменён. Движок остановлен.' : (error instanceof Error ? error.message : 'Не удалось включить защиту.'), strategy: null });
      return this.getState();
    } finally {
      clearTimeout(timer);
      if (this.controller === controller) this.controller = null;
    }
  }
  private disable(persist: boolean): Promise<ZapretState> {
    if (this.action) {
      this.controller?.abort();
      return this.action.then(async () => this.finishDisable(persist));
    }
    return this.finishDisable(persist);
  }
  private async finishDisable(persist: boolean): Promise<ZapretState> {
    if (this.state.phase === 'off' && !this.deps.engine.isRunning()) {
      if (persist) { this.preferences = { ...this.preferences, enabled: false }; await this.deps.writePreferences(this.preferences).catch(() => undefined); }
      return this.getState();
    }
    this.shuttingDown = true;
    this.publish({ ...this.state, phase: 'stopping', enabled: false, detail: 'Останавливаем встроенный процесс.' });
    this.controller?.abort();
    try { await this.deps.engine.stop(); }
    finally {
      if (persist) { this.preferences = { ...this.preferences, enabled: false }; await this.deps.writePreferences(this.preferences).catch(() => undefined); }
      this.shuttingDown = false;
      this.publish({ ...this.state, phase: 'off', enabled: false, progress: null, detail: 'Защита выключена.' });
    }
    return this.getState();
  }
  async close(): Promise<void> {
    this.shuttingDown = true; this.controller?.abort();
    if (this.action) await this.action.catch(() => undefined);
    await this.deps.engine.dispose();
    this.removeExitListener();
  }
}

export type StateListener = (state: ZapretState) => void;
export class StateSubscriptions {
  private listeners = new Set<StateListener>();
  add(listener: StateListener): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(state: ZapretState): void { for (const listener of this.listeners) listener(state); }
}

export type ProbeResults = ProbeResult[];
