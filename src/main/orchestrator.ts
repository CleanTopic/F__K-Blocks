import type { Strategy } from '../engine/strategies';
import { ENGINE_LOG_TAIL_LINES, PROBE_CONCURRENCY, PROBE_TIMEOUT_MS, SELECTION_TIMEOUT_MS } from '../shared/config';
import type { InspectionReport, ProbeReport, ZapretState } from '../shared/contracts';
import type { ServicePlan } from '../shared/service-plan';

export const NO_SERVICES_MESSAGE =
  'Нет включённых сервисов для проверки. Включите хотя бы один сервис в разделе «Сервисы и исключения».';

/** Extra time for probing user services: each strategy probes them on top of the built-in targets. */
export function customProbeBudgetMs(plan: Pick<ServicePlan, 'targets'>, strategyCount: number): number {
  const custom = plan.targets.filter((target) => target.reachOnly).length;
  return Math.ceil(custom / PROBE_CONCURRENCY) * PROBE_TIMEOUT_MS * strategyCount;
}

export interface EngineController {
  start(id: string, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  isRunning(): boolean;
  onExit(listener: (code: number | null) => void): () => void;
  /** Recent engine output; used to explain why a strategy failed. */
  getLog?(): string[];
}
export interface OrchestratorDependencies {
  inspect(): Promise<InspectionReport>;
  /**
   * Reads the saved user settings and prepares everything a run needs (hostlist files for the
   * engine). Called at the start of every selection, before `strategies()` and `engine.start()`.
   */
  loadPlan(): Promise<ServicePlan>;
  strategies(report: InspectionReport): Strategy[];
  probe(signal: AbortSignal, plan: ServicePlan): Promise<ProbeReport>;
  engine: EngineController;
  readPreferences(): Promise<{ enabled: boolean; lastStrategy: string | null }>;
  writePreferences(value: { enabled: boolean; lastStrategy: string | null }): Promise<void>;
  onState?(state: ZapretState): void;
  timeoutMs?: number;
  /** Diagnostic sink; defaults to console.warn. */
  log?(message: string): void;
}

const initialState = (): ZapretState => ({
  phase: 'off',
  enabled: false,
  detail: 'Ожидание запуска.',
  strategy: null,
  progress: null,
  report: null,
  results: [],
});
const abortError = () => Object.assign(new Error('Операция отменена.'), { name: 'AbortError' });

/** Serializes all user and startup actions and owns the strategy/probe lifecycle. */
export class ZapretOrchestrator {
  private state = initialState();
  private controller: AbortController | null = null;
  private action: Promise<ZapretState> | null = null;
  private shuttingDown = false;
  private closed = false;
  /** In-flight engine stop; concurrent disable requests share it. */
  private stopping: Promise<ZapretState> | null = null;
  private stopPersists = false;
  /** The user's latest wish, so an enable request made while stopping is not lost. */
  private wantEnabled = true;
  private preferences = { enabled: true, lastStrategy: null as string | null };
  private readonly removeExitListener: () => void;
  constructor(private readonly deps: OrchestratorDependencies) {
    this.removeExitListener = deps.engine.onExit((code) => {
      if (this.shuttingDown || this.state.phase === 'stopping') return;
      const phase = this.state.phase;
      this.log(`Движок завершился (код ${code ?? 'нет'}) в фазе «${phase}».`);
      // While a selection is running it notices the exit itself (start() rejects or isRunning() is false).
      // Without a running selection nobody else would leave the transient or running phase.
      if (phase === 'on' || ((phase === 'checking' || phase === 'testing') && !this.action)) {
        this.publish({
          ...this.state,
          phase: 'error',
          enabled: false,
          progress: null,
          strategy: null,
          detail: 'Движок неожиданно завершился. Повторите запуск.',
        });
      }
    });
  }
  private log(message: string): void {
    (this.deps.log ?? ((text: string) => console.warn(`[orchestrator] ${text}`)))(message);
  }
  private logEngineTail(): void {
    const lines = this.deps.engine.getLog?.().slice(-ENGINE_LOG_TAIL_LINES) ?? [];
    if (lines.length) this.log(`Последние строки журнала движка:\n${lines.join('\n')}`);
  }
  getState(): ZapretState {
    return structuredClone(this.state);
  }
  private publish(state: ZapretState): void {
    this.state = state;
    this.deps.onState?.(this.getState());
  }
  async initialize(): Promise<ZapretState> {
    this.preferences = await this.deps.readPreferences().catch(() => ({ enabled: true, lastStrategy: null }));
    const report = await this.deps.inspect().catch(() => null);
    if (!report || report.status === 'failed' || report.status === 'not-found') {
      this.publish({
        ...initialState(),
        phase: 'error',
        enabled: false,
        detail: 'Встроенный комплект не прошёл локальную проверку. Переустановите приложение.',
        report,
      });
      return this.getState();
    }
    this.publish({
      ...initialState(),
      phase: 'checking',
      detail: 'Локальная проверка завершена. Проверяется доступность сервисов.',
      report,
    });
    if (this.preferences.enabled) return this.enable();
    this.publish({
      ...this.state,
      phase: 'off',
      enabled: false,
      detail: 'Автоматический запуск отключён в прошлой сессии.',
    });
    return this.getState();
  }
  setEnabled(enabled: boolean): Promise<ZapretState> {
    this.wantEnabled = enabled;
    if (enabled) return this.enable();
    return this.disable(true);
  }
  /** Stops the engine and starts a fresh selection, so changed settings take effect. */
  async restart(): Promise<ZapretState> {
    this.wantEnabled = true;
    await this.disable(false);
    // The user may have switched protection off while the restart was stopping the engine.
    return this.wantEnabled ? this.enable() : this.getState();
  }
  private enable(): Promise<ZapretState> {
    if (this.action) return this.action;
    // Stop in progress: start after it completes, unless the user changed their mind meanwhile.
    if (this.stopping)
      return this.stopping.then(() => (this.wantEnabled && !this.closed ? this.enable() : this.getState()));
    if (this.state.phase === 'on' && this.deps.engine.isRunning()) return Promise.resolve(this.getState());
    if (this.shuttingDown || this.closed) return Promise.resolve(this.getState());
    const action = this.runSelection().finally(() => {
      if (this.action === action) this.action = null;
    });
    this.action = action;
    return action;
  }
  private async runSelection(): Promise<ZapretState> {
    const controller = new AbortController();
    this.controller = controller;
    const baseTimeout = this.deps.timeoutMs ?? SELECTION_TIMEOUT_MS;
    // The selection timeout aborts the same controller as user cancellation; this flag tells them apart.
    let timedOutAfterMs: number | null = null;
    const startTimer = (ms: number) =>
      setTimeout(() => {
        timedOutAfterMs = ms;
        controller.abort();
      }, ms);
    let timer = startTimer(baseTimeout);
    let active = false;
    try {
      const report = await this.deps.inspect();
      if (report.status === 'failed' || report.status === 'not-found' || report.luaInitArgs.length < 2)
        throw new Error('Встроенный комплект не прошёл локальную проверку.');
      this.publish({
        ...this.state,
        phase: 'checking',
        enabled: false,
        report,
        detail: 'Проверяем готовность встроенного комплекта.',
      });
      const plan = await this.deps.loadPlan();
      if (!plan.checked.length) throw new Error(NO_SERVICES_MESSAGE);
      const checkedNames = plan.checked.map((service) => service.name).join(', ');
      const strategies = this.deps.strategies(report);
      if (!strategies.length) throw new Error('Для встроенного комплекта нет доступных стратегий.');
      clearTimeout(timer);
      timer = startTimer(baseTimeout + customProbeBudgetMs(plan, strategies.length));
      const ordered = [...strategies];
      if (this.preferences.lastStrategy)
        ordered.sort(
          (a, b) => Number(b.id === this.preferences.lastStrategy) - Number(a.id === this.preferences.lastStrategy),
        );
      let lastReport: ProbeReport | null = null;
      for (let index = 0; index < ordered.length; index++) {
        if (controller.signal.aborted) throw abortError();
        const strategy = ordered[index];
        this.publish({
          ...this.state,
          phase: 'testing',
          enabled: false,
          strategy: strategy.name,
          progress: { current: index + 1, total: ordered.length },
          detail: `Проверяем стратегию ${index + 1} из ${ordered.length}.`,
          results: [],
        });
        try {
          await this.deps.engine.start(strategy.id, controller.signal);
          active = true;
          if (!this.deps.engine.isRunning()) throw new Error('Процесс движка завершился до проверки.');
          lastReport = await this.deps.probe(controller.signal, plan);
          this.publish({ ...this.state, results: lastReport.results });
          if (controller.signal.aborted) throw abortError();
          if (!(lastReport.ok && this.deps.engine.isRunning())) {
            this.log(
              `Стратегия «${strategy.name}» не подтверждена: ${this.deps.engine.isRunning() ? lastReport.summary : 'процесс движка завершился во время проверки.'}`,
            );
            this.logEngineTail();
          } else {
            this.preferences = { enabled: true, lastStrategy: strategy.id };
            // Remembering the strategy is best-effort: a write failure must not discard a working strategy.
            await this.deps.writePreferences(this.preferences).catch((error: unknown) => {
              this.log(`Не удалось сохранить настройки: ${error instanceof Error ? error.message : String(error)}`);
            });
            this.publish({
              ...this.state,
              phase: 'on',
              enabled: true,
              detail: lastReport.summary,
              strategy: strategy.name,
              progress: null,
              results: lastReport.results,
            });
            return this.getState();
          }
        } catch (error) {
          if (controller.signal.aborted || (error as Error)?.name === 'AbortError') throw abortError();
          // A strategy that cannot be confirmed is stopped before trying the next one.
          this.log(
            `Стратегия «${strategy.name}» не запущена: ${error instanceof Error ? error.message : String(error)}`,
          );
          this.logEngineTail();
        }
        if (active) {
          await this.deps.engine.stop();
          active = false;
        }
      }
      throw new Error(
        lastReport?.offline
          ? 'Сеть недоступна: ни один сервис не подтвердил соединение.'
          : `Доступность сервисов (${checkedNames}) не подтверждена ни одной стратегией.`,
      );
    } catch (error) {
      if (active || this.deps.engine.isRunning()) await this.deps.engine.stop().catch(() => undefined);
      const timedOut = timedOutAfterMs !== null;
      const cancelled = !timedOut && (controller.signal.aborted || (error as Error)?.name === 'AbortError');
      if (timedOut) this.log(`Подбор стратегии прерван по таймауту (${timedOutAfterMs} мс).`);
      else if (!cancelled)
        this.log(`Подбор стратегии завершился ошибкой: ${error instanceof Error ? error.message : String(error)}`);
      this.publish({
        ...this.state,
        phase: cancelled ? 'off' : 'error',
        enabled: false,
        progress: null,
        detail: cancelled
          ? 'Подбор отменён. Движок остановлен.'
          : timedOut
            ? `Не удалось подобрать стратегию за ${Math.round(Number(timedOutAfterMs) / 1000)} с. Движок остановлен.`
            : error instanceof Error
              ? error.message
              : 'Не удалось включить защиту.',
        strategy: null,
      });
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
    if (this.stopping) {
      if (!persist || this.stopPersists) return this.stopping;
      // Joined a stop that does not persist (restart): the user's "off" still has to be saved.
      return this.stopping.then(async () => {
        await this.persistDisabled();
        return this.getState();
      });
    }
    if (this.state.phase === 'off' && !this.deps.engine.isRunning()) {
      if (persist) {
        await this.persistDisabled();
      }
      return this.getState();
    }
    const stop = this.stopEngine(persist).finally(() => {
      if (this.stopping === stop) this.stopping = null;
    });
    this.stopping = stop;
    this.stopPersists = persist;
    return stop;
  }
  private async persistDisabled(): Promise<void> {
    this.preferences = { ...this.preferences, enabled: false };
    await this.deps.writePreferences(this.preferences).catch((error: unknown) => {
      this.log(`Не удалось сохранить настройки: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  private async stopEngine(persist: boolean): Promise<ZapretState> {
    this.shuttingDown = true;
    this.publish({ ...this.state, phase: 'stopping', enabled: false, detail: 'Останавливаем встроенный процесс.' });
    this.controller?.abort();
    try {
      await this.deps.engine.stop();
    } finally {
      if (persist) {
        await this.persistDisabled();
      }
      this.shuttingDown = false;
      this.publish({ ...this.state, phase: 'off', enabled: false, progress: null, detail: 'Защита выключена.' });
    }
    return this.getState();
  }
  async close(): Promise<void> {
    this.closed = true;
    this.shuttingDown = true;
    this.controller?.abort();
    if (this.action) await this.action.catch(() => undefined);
    await this.deps.engine.dispose();
    this.removeExitListener();
  }
}
