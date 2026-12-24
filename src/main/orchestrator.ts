import { DOMAIN_STRATEGIES, type DomainSearch } from './domain-search';
import { candidateId, type AutoCandidate, type CandidateProtocol } from '../engine/blockcheck';
import type { Strategy } from '../engine/strategies';
import type { ProbeOptions } from '../diagnostics/probes';
import { describeProbe, formatAttempt, formatRemaining } from './attempt-log';
import { screenTimeoutMs } from './screen-timeout';
import {
  AUTO_STRATEGY_BUDGETS,
  AUTO_STRATEGY_READY_SETTLE_MS,
  AUTO_STRATEGY_SETTLE_MS,
  ENGINE_LOG_TAIL_LINES,
  PROBE_CONCURRENCY,
  PROBE_TIMEOUT_MS,
  SELECTION_TIMEOUT_MS,
  ZAPRET2_VERSION,
} from '../shared/config';
import type {
  AutoSearchMode,
  GeneratedStrategy,
  InspectionReport,
  ProbeReport,
  ZapretState,
} from '../shared/contracts';
import type { ServicePlan } from '../shared/service-plan';

const STUCK_ENGINE = 'Не удалось остановить процесс движка. Завершите winws2.exe в диспетчере задач.';

export const NO_SERVICES_MESSAGE =
  'Нет включённых сервисов для проверки. Включите хотя бы один сервис в разделе «Сервисы и исключения».';

/** Extra time for probing user services: each strategy probes them on top of the built-in targets. */
export function customProbeBudgetMs(plan: Pick<ServicePlan, 'targets'>, strategyCount: number): number {
  const custom = plan.targets.filter((target) => target.reachOnly).length;
  return Math.ceil(custom / PROBE_CONCURRENCY) * PROBE_TIMEOUT_MS * strategyCount;
}

/** Desync chains of an automatically found strategy; the engine re-validates them before building the command line. */
export interface GeneratedLaunch {
  name: string;
  /** TLS chain. */
  args: readonly string[];
  httpArgs?: readonly string[] | null;
  quicArgs?: readonly string[] | null;
}

const AUTO_ADVICE =
  'Что можно сделать: отключите другой VPN или антивирус, перехватывающий трафик, попробуйте другое подключение (например, раздачу с телефона) и запустите подбор снова.';

export interface AppScope {
  files: readonly string[];
  exclude?: boolean;
  onMatch(): void;
  onStrategy?(number: number): void;
}

export interface EngineController {
  /** `generated` is set for strategies of the automatic search; `id` then is their candidate id. */
  start(id: string, signal: AbortSignal, generated?: GeneratedLaunch, scope?: AppScope): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  isRunning(): boolean;
  onExit(listener: (code: number | null) => void): () => void;
  /** Recent engine output; used to explain why a strategy failed. */
  getLog?(): string[];
  /** True when the engine itself reported that it captures traffic; otherwise a pause is needed before probing. */
  readyConfirmed?(): boolean;
}
export interface OrchestratorDependencies {
  domainSearch?: DomainSearch;
  inspect(): Promise<InspectionReport>;
  /**
   * Reads the saved user settings and prepares everything a run needs (hostlist files for the
   * engine). Called at the start of every selection, before `strategies()` and `engine.start()`.
   */
  loadPlan(): Promise<ServicePlan>;
  strategies(report: InspectionReport): Strategy[];
  /**
   * `web` is the quick screen of the automatic search: only the decisive page of each service, one request each
   * (the rule that decides availability is the same). The default is the complete set of probes.
   */
  probe(signal: AbortSignal, plan: ServicePlan, mode?: 'full' | 'web', options?: ProbeOptions): Promise<ProbeReport>;
  engine: EngineController;
  readPreferences(): Promise<StoredPreferences>;
  writePreferences(value: StoredPreferences): Promise<void>;
  onState?(state: ZapretState): void;
  timeoutMs?: number;
  /**
   * Candidates of the automatic search for one protocol, in the order they are tried. Without it the search is
   * off and a failure of the ready-made strategies is final.
   */
  autoCandidates?(protocol: CandidateProtocol, mode: AutoSearchMode): AutoCandidate[];
  /** Hard time budget of the TLS stage of the search; defaults to AUTO_STRATEGY_BUDGETS[mode].tlsMs. */
  autoTimeoutMs?: number;
  /** Pause before probing a generated candidate; defaults to AUTO_STRATEGY_SETTLE_MS. */
  autoSettleMs?: number;
  /** zapret2 version recorded with a found strategy; defaults to ZAPRET2_VERSION. */
  zapretVersion?: string;
  now?(): Date;
  /** Diagnostic sink; defaults to console.warn. */
  log?(message: string): void;
}

/** What the orchestrator persists; `generatedStrategy` may be missing in older callers and means "none". */
export interface StoredPreferences {
  enabled: boolean;
  lastStrategy: string | null;
  generatedStrategy?: GeneratedStrategy | null;
}

const initialState = (): ZapretState => ({
  phase: 'off',
  enabled: false,
  detail: 'Ожидание запуска.',
  strategy: null,
  progress: null,
  report: null,
  results: [],
  generatedStrategy: null,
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
  /** The strategy of the automatic search; part of the persisted preferences. */
  private generated: GeneratedStrategy | null = null;
  private readonly removeExitListener: () => void;
  /** The plan of the last selection, so a changed network can be checked without rewriting the hostlists. */
  private lastPlan: ServicePlan | null = null;
  /** The last failure was an engine that died or a missing internet: waking up may fix it, unlike a failed search. */
  private retryOnWake = false;
  constructor(private readonly deps: OrchestratorDependencies) {
    this.removeExitListener = deps.engine.onExit((code) => {
      if (this.shuttingDown || this.state.phase === 'stopping') return;
      const phase = this.state.phase;
      this.log(`Движок завершился (код ${code ?? 'нет'}) в фазе «${phase}».`);
      // While a selection is running it notices the exit itself (start() rejects or isRunning() is false).
      // Without a running selection nobody else would leave the transient or running phase.
      if (phase === 'on' || ((phase === 'checking' || phase === 'testing') && !this.action)) {
        this.retryOnWake = true;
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
  /** Engine output is logged in full for the first failures of a selection only; later ones add a line each. */
  private tailBudget = 0;
  private logEngineTail(force = false): void {
    if (!force && this.tailBudget <= 0) return;
    this.tailBudget--;
    const lines = this.deps.engine.getLog?.().slice(-ENGINE_LOG_TAIL_LINES) ?? [];
    if (lines.length) this.log(`Последние строки журнала движка:\n${lines.join('\n')}`);
  }
  getState(): ZapretState {
    return structuredClone(this.state);
  }
  private publish(state: ZapretState): void {
    if (state.phase !== this.state.phase)
      this.log(`Состояние zapret: ${this.state.phase} → ${state.phase}${state.detail ? `. ${state.detail}` : ''}`);
    this.state = state;
    this.deps.onState?.(this.getState());
  }
  async initialize(): Promise<ZapretState> {
    const stored = await this.deps
      .readPreferences()
      .catch(() => ({ enabled: true, lastStrategy: null }) as StoredPreferences);
    this.preferences = { enabled: stored.enabled, lastStrategy: stored.lastStrategy };
    this.generated = stored.generatedStrategy ?? null;
    const report = await this.deps.inspect().catch(() => null);
    if (!report || report.status === 'failed' || report.status === 'not-found') {
      this.publish({
        ...initialState(),
        phase: 'error',
        enabled: false,
        detail: 'Встроенный комплект не прошёл локальную проверку. Переустановите приложение.',
        report,
        generatedStrategy: this.generated,
      });
      return this.getState();
    }
    this.publish({
      ...initialState(),
      phase: 'checking',
      detail: 'Локальная проверка завершена. Проверяется доступность сервисов.',
      report,
      generatedStrategy: this.generated,
    });
    if (this.preferences.enabled) return this.enable(report.installation.macProxyPort ? report : undefined);
    this.publish({
      ...this.state,
      phase: 'off',
      enabled: false,
      detail: 'Автоматический запуск отключён в прошлой сессии.',
    });
    return this.getState();
  }
  /**
   * The computer woke up or the network changed. An engine that died or a selection that failed without internet is
   * started again; after a network change a running strategy is checked once more, because another provider may block
   * differently. A failed full search is repeated only when the network really changed.
   */
  async recheck(reason: string, networkChanged: boolean): Promise<void> {
    if (this.closed || this.shuttingDown || this.stopping || this.action) return;
    if (!this.wantEnabled || !this.preferences.enabled) return;
    const { phase } = this.state;
    if (phase === 'error') {
      if (!networkChanged && !this.retryOnWake) return;
      this.log(`После события «${reason}» повторяем запуск защиты.`);
      await this.enable();
      return;
    }
    if (phase !== 'on') return;
    if (!this.deps.engine.isRunning()) {
      this.log(`После события «${reason}» процесс движка не найден, запускаем заново.`);
      return this.startOver();
    }
    if (!networkChanged || !this.lastPlan) return;
    if (await this.stillWorks(this.lastPlan)) {
      this.log(`После события «${reason}» стратегия «${this.state.strategy}» работает.`);
      return;
    }
    this.log(`После события «${reason}» стратегия «${this.state.strategy}» не подтверждена, подбираем заново.`);
    return this.startOver();
  }
  private async startOver(): Promise<void> {
    await this.finishDisable(false);
    if (this.wantEnabled && !this.closed) await this.enable();
  }
  /** Two checks of the decisive pages: one failure may be a hiccup of the new network; offline proves nothing. */
  private async stillWorks(plan: ServicePlan): Promise<boolean> {
    const controller = new AbortController();
    this.controller = controller;
    let works = true;
    const action = (async () => {
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await this.deps.probe(controller.signal, plan, 'web', { failFast: true });
          works = controller.signal.aborted || result.ok || result.offline;
          if (works) return;
        }
      } catch {
        works = true;
      } finally {
        if (this.controller === controller) this.controller = null;
      }
    })().then(() => this.getState());
    this.action = action;
    await action.finally(() => {
      if (this.action === action) this.action = null;
    });
    return works;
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
  private enable(checked?: InspectionReport): Promise<ZapretState> {
    if (this.action) return this.action;
    // Stop in progress: start after it completes, unless the user changed their mind meanwhile.
    if (this.stopping)
      return this.stopping.then(() => (this.wantEnabled && !this.closed ? this.enable() : this.getState()));
    if (this.state.phase === 'on' && this.deps.engine.isRunning()) return Promise.resolve(this.getState());
    if (this.shuttingDown || this.closed) return Promise.resolve(this.getState());
    const action = this.runSelection(checked).finally(() => {
      if (this.action === action) this.action = null;
    });
    this.action = action;
    return action;
  }
  private async runSelection(checked?: InspectionReport): Promise<ZapretState> {
    const controller = new AbortController();
    this.controller = controller;
    this.tailBudget = 3;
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
    let autoChecked = 0;
    let autoTotal = 0;
    let sawOffline = false;
    this.retryOnWake = false;
    try {
      const report = checked ?? (await this.deps.inspect());
      if (
        report.status === 'failed' ||
        report.status === 'not-found' ||
        (!report.installation.macProxyPort && report.luaInitArgs.length < 2)
      )
        throw new Error('Встроенный комплект не прошёл локальную проверку.');
      this.publish({
        ...this.state,
        phase: 'checking',
        enabled: false,
        report,
        detail: 'Проверяем готовность встроенного комплекта.',
      });
      const plan = await this.deps.loadPlan();
      this.lastPlan = plan;
      const exclude = !plan.zapretApps?.length;
      const files = exclude ? plan.zapretExcludedApps : plan.zapretApps;
      if (files?.length) {
        if (exclude && !plan.checked.length) throw new Error(NO_SERVICES_MESSAGE);
        // A probe from Electron cannot prove that a different process works. Let its live connections train Lua.
        const strategy = exclude ? 'Автоподбор для сервисов с исключениями' : 'Автоподбор для приложений';
        let matches = 0;
        let lastStrategy: string | undefined;
        const detail = () =>
          matches
            ? `Обработано соединений: ${matches}. ` +
              (lastStrategy
                ? `Последняя успешная стратегия TLS: ${lastStrategy}.`
                : 'Стратегии подбираются по доменам.')
            : exclude
              ? 'Ожидаем трафик выбранных сервисов. Исключения программ активны.'
              : 'Откройте выбранную программу и создайте новое соединение. Ожидаем трафик.';
        const refresh = () => {
          if (this.state.phase === 'on' && this.state.strategy === strategy)
            this.publish({ ...this.state, detail: detail() });
        };
        this.publish({
          ...this.state,
          strategy,
          results: [],
          progress: null,
          detail: 'Проверяем доступ к сетевым подключениям Windows.',
        });
        await this.deps.engine.start('app-auto', controller.signal, undefined, {
          files,
          exclude,
          onMatch: () => {
            matches++;
            refresh();
          },
          onStrategy: (number) => {
            lastStrategy = DOMAIN_STRATEGIES[number - 1];
            refresh();
          },
        });
        active = true;
        if (controller.signal.aborted) throw abortError();
        if (!this.deps.engine.isRunning()) throw new Error('Движок zapret остановился до начала обработки приложений.');
        this.preferences = { ...this.preferences, enabled: true };
        await this.savePreferences();
        if (controller.signal.aborted) throw abortError();
        if (!this.deps.engine.isRunning()) throw new Error('Движок zapret остановился.');
        this.publish({ ...this.state, phase: 'on', enabled: true, detail: detail() });
        return this.getState();
      }
      if (!plan.checked.length) throw new Error(NO_SERVICES_MESSAGE);
      const checkedNames = plan.checked.map((service) => service.name).join(', ');
      const strategies = this.deps.strategies(report);
      if (!strategies.length) throw new Error('Для встроенного комплекта нет доступных стратегий.');
      clearTimeout(timer);
      const domains = this.deps.domainSearch;
      const rounds = domains ? DOMAIN_STRATEGIES.length + 1 : 0;
      timer = startTimer(
        baseTimeout + rounds * PROBE_TIMEOUT_MS + customProbeBudgetMs(plan, strategies.length + rounds),
      );
      const entries = this.orderEntries(strategies);
      // tpws already verifies the decisive pages over SOCKS5. Only full mode repeats that same check.
      const singlePass = !!report.installation.macProxyPort && plan.autoSearch === 'fast';
      this.log(
        `Подбор стратегии: сервисы — ${checkedNames}; готовых стратегий ${entries.length} (${entries.map((entry) => entry.strategy.name).join('; ')}); автоподбор: ${plan.autoSearch === 'full' ? 'полный' : 'быстрый'}.`,
      );
      let lastReport: ProbeReport | null = null;
      let screenTimeout = PROBE_TIMEOUT_MS;
      let measureNetwork = true;
      let retryDomains = false;

      /** Starts one strategy and probes it. True: it works, the state is "on" and the engine keeps running. */
      const attempt = async (
        strategy: Strategy,
        launch: GeneratedLaunch | undefined,
        discovered: AutoCandidate | null,
        position: string,
      ): Promise<boolean> => {
        const began = Date.now();
        let startMs: number | null = null;
        let ready: boolean | null = null;
        let probeMs: number | null = null;
        const note = (ok: boolean, error?: string) =>
          this.log(
            formatAttempt({
              position,
              name: strategy.name,
              args: launch?.args ?? [strategy.id],
              startMs,
              ready,
              probeMs,
              results: thisReport?.results ?? [],
              error,
              ok,
              totalMs: Date.now() - began,
            }),
          );
        let thisReport: ProbeReport | null = null;
        try {
          await this.deps.engine.start(strategy.id, controller.signal, launch);
          startMs = Date.now() - began;
          ready = this.deps.engine.readyConfirmed?.() ?? null;
          active = true;
          // WinDivert reports ready before Lua initialization has completed.
          if (strategy.id === 'domain-auto') await this.settle(controller.signal, AUTO_STRATEGY_READY_SETTLE_MS);
          if (!this.deps.engine.isRunning()) throw new Error('Процесс движка завершился до проверки.');
          if (launch) await this.settle(controller.signal, ready ? AUTO_STRATEGY_READY_SETTLE_MS : undefined);
          // Everything except the saved strategy is screened with the decisive pages only (one short wave instead of
          // ~40 probes). Fast mode confirms the same decisive pages without waiting for optional diagnostics.
          const confirmation = plan.autoSearch === 'fast' ? { confirmOnly: true } : undefined;
          const screened = discovered !== null || !launch;
          const probeStarted = Date.now();
          // Keep both service results for presets. Only short-circuit the large generated search.
          lastReport = thisReport = await this.deps.probe(
            controller.signal,
            plan,
            screened ? 'web' : undefined,
            screened
              ? {
                  failFast: discovered !== null || (singlePass && strategy !== entries.at(-1)?.strategy),
                  timeoutMs: screenTimeout,
                  ...(measureNetwork ? { includeControls: true } : {}),
                }
              : confirmation,
          );
          if (measureNetwork) {
            screenTimeout = screenTimeoutMs(lastReport.results);
            measureNetwork = false;
          }
          if (screened && !singlePass && lastReport.ok && this.deps.engine.isRunning() && !controller.signal.aborted)
            lastReport = thisReport = await this.deps.probe(controller.signal, plan, undefined, confirmation);
          if (domains && strategy.id === 'domain-auto' && !controller.signal.aborted && this.deps.engine.isRunning()) {
            retryDomains = domains.update(lastReport);
          }
          probeMs = Date.now() - probeStarted;
          if (lastReport.offline) sawOffline = true;
          this.publish({ ...this.state, results: lastReport.results });
          if (controller.signal.aborted) throw abortError();
          const works = lastReport.ok && this.deps.engine.isRunning();
          note(works);
          if (!works) {
            this.log(
              `Стратегия «${strategy.name}» не подтверждена: ${this.deps.engine.isRunning() ? lastReport.summary : 'процесс движка завершился во время проверки.'}`,
            );
            this.logEngineTail(!this.deps.engine.isRunning());
          } else {
            const confirmedAt = (this.deps.now?.() ?? new Date()).toISOString();
            // The saved strategy of this computer passed again: remember when.
            if (!discovered && launch && this.generated?.id === strategy.id)
              this.generated = { ...this.generated, lastSuccessAt: confirmedAt };
            if (discovered) {
              this.generated = {
                id: discovered.id,
                name: discovered.name,
                args: [...discovered.args],
                createdAt: confirmedAt,
                lastSuccessAt: confirmedAt,
                zapretVersion: this.deps.zapretVersion ?? ZAPRET2_VERSION,
              };
            }
            this.preferences = { enabled: true, lastStrategy: strategy.id };
            // Remembering the strategy is best-effort: a write failure must not discard a working strategy.
            await this.savePreferences();
            if (controller.signal.aborted) throw abortError();
            if (!this.deps.engine.isRunning()) throw new Error('Движок zapret остановился.');
            this.publish({
              ...this.state,
              phase: 'on',
              enabled: true,
              detail: lastReport.summary,
              strategy: strategy.name,
              progress: null,
              results: lastReport.results,
              generatedStrategy: this.generated,
            });
            return true;
          }
        } catch (error) {
          if (controller.signal.aborted || (error as Error)?.name === 'AbortError') throw abortError();
          // A strategy that cannot be confirmed is stopped before trying the next one.
          if (['EADDRINUSE', 'FKB_ORPHAN'].includes((error as NodeJS.ErrnoException)?.code ?? '')) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          note(false, reason);
          this.log(`Стратегия «${strategy.name}» не запущена: ${reason}`);
          this.logEngineTail(true);
        }
        if (active) {
          await this.deps.engine.stop();
          active = false;
        }
        return false;
      };

      if (domains) {
        domains.begin(plan);
        const auto = { id: 'domain-auto', name: 'Автоподбор по доменам', args: [] };
        for (let round = 1; round <= DOMAIN_STRATEGIES.length; round++) {
          if (controller.signal.aborted) throw abortError();
          retryDomains = false;
          this.publish({
            ...this.state,
            phase: 'testing',
            enabled: false,
            strategy: auto.name,
            progress: { current: round, total: DOMAIN_STRATEGIES.length },
            detail: 'Проверяем каждый домен отдельно.',
            results: round === 1 ? [] : this.state.results.filter((r) => r.ok),
          });
          if (await attempt(auto, undefined, null, 'домены ' + round)) return this.getState();
          if (!retryDomains) break;
        }
        if (controller.signal.aborted) throw abortError();
        const preset = { id: 'preset2', name: 'Preset 2', args: [] };
        this.publish({
          ...this.state,
          phase: 'testing',
          enabled: false,
          strategy: preset.name,
          progress: null,
          detail: 'Проверяем профиль preset2_example.',
          results: [],
        });
        if (await attempt(preset, undefined, null, 'preset2')) return this.getState();
        this.log('Автоподбор по доменам и preset2 не подтвердили доступность. Переходим к резервному перебору.');
      }

      for (let index = 0; index < entries.length; index++) {
        if (controller.signal.aborted) throw abortError();
        const { strategy, launch } = entries[index];
        this.publish({
          ...this.state,
          phase: 'testing',
          enabled: false,
          strategy: strategy.name,
          progress: { current: index + 1, total: entries.length },
          detail: `Проверяем стратегию ${index + 1} из ${entries.length}.`,
          results: [],
        });
        if (await attempt(strategy, launch, null, `${index + 1} из ${entries.length}`)) return this.getState();
        if (launch && this.generated?.id === strategy.id)
          this.log(
            `Сохранённая стратегия «${strategy.name}» перестала работать (последний успех: ${this.generated.lastSuccessAt ?? this.generated.createdAt}). Проверим готовые, затем подберём новую.`,
          );
      }

      // Every ready-made strategy failed. The search makes sense only if the network itself works:
      // an engine that cannot start or a missing connection would fail every candidate the same way.
      const probeReport = lastReport as ProbeReport | null;
      if (this.deps.autoCandidates && probeReport && !probeReport.offline && !controller.signal.aborted) {
        // A saved strategy was tried above; its TLS chain is not tried a second time (its id may differ: HTTP/QUIC chains).
        const tried = new Set(
          entries.flatMap((entry) => (entry.launch ? [entry.strategy.id, candidateId(entry.launch.args)] : [])),
        );
        const candidates = this.deps
          .autoCandidates('tls', plan.autoSearch)
          .filter((candidate) => !tried.has(candidate.id));
        if (candidates.length) {
          autoTotal = candidates.length;
          // The search has its own budget: it starts counting when the ready-made strategies are done.
          clearTimeout(timer);
          timer = startTimer(
            (this.deps.autoTimeoutMs ?? AUTO_STRATEGY_BUDGETS[plan.autoSearch].tlsMs) +
              customProbeBudgetMs(plan, candidates.length),
          );
          this.log(
            `Готовые стратегии не подошли. Автоподбор (${plan.autoSearch === 'full' ? 'полный' : 'быстрый'}): ${autoTotal} вариантов.`,
          );
          const baseline = await this.logBaseline(controller.signal, plan);
          screenTimeout = screenTimeoutMs(baseline?.results ?? probeReport.results);
          this.log(`Таймаут быстрой проверки кандидата: ${screenTimeout} мс (обычный ${PROBE_TIMEOUT_MS} мс).`);
          const searchStarted = Date.now();
          let inExtended = false;
          for (const candidate of candidates) {
            if (controller.signal.aborted) throw abortError();
            autoChecked++;
            if (candidate.extended && !inExtended) {
              inExtended = true;
              this.log(
                `Автоподбор: основные варианты закончились, дальше расширенные (полные списки blockcheck2), осталось ${autoTotal - autoChecked + 1}.`,
              );
            }
            const remaining =
              autoChecked > 5
                ? formatRemaining(((Date.now() - searchStarted) / (autoChecked - 1)) * (autoTotal - autoChecked + 1))
                : '';
            this.publish({
              ...this.state,
              phase: 'generating',
              enabled: false,
              strategy: candidate.name,
              progress: { current: autoChecked, total: autoTotal },
              detail: `Готовые стратегии не подошли. Автоподбор: вариант ${autoChecked} из ${autoTotal}.${remaining ? ` Осталось ${remaining}.` : ''}`,
              results: [],
            });
            const launch = { name: candidate.name, args: candidate.args };
            if (
              await attempt(
                { id: candidate.id, name: candidate.name, args: [] },
                launch,
                candidate,
                `${autoChecked} из ${autoTotal}`,
              )
            )
              return this.getState();
          }
        }
      }
      throw new Error(
        probeReport?.offline
          ? 'Сеть недоступна: ни один сервис не подтвердил соединение.'
          : autoChecked
            ? `Готовые стратегии и автоподбор (проверено вариантов: ${autoChecked}) не подтвердили доступность: ${checkedNames}. ${AUTO_ADVICE}`
            : `Доступность сервисов (${checkedNames}) не подтверждена ни одной стратегией.`,
      );
    } catch (error) {
      if (active || this.deps.engine.isRunning()) await this.deps.engine.stop().catch(() => undefined);
      const stuck = this.deps.engine.isRunning();
      this.retryOnWake = sawOffline && !stuck;
      const timedOut = timedOutAfterMs !== null;
      const cancelled = !timedOut && (controller.signal.aborted || (error as Error)?.name === 'AbortError');
      if (timedOut) this.log(`Подбор стратегии прерван по таймауту (${timedOutAfterMs} мс).`);
      else if (!cancelled)
        this.log(`Подбор стратегии завершился ошибкой: ${error instanceof Error ? error.message : String(error)}`);
      this.publish({
        ...this.state,
        phase: cancelled && !stuck ? 'off' : 'error',
        enabled: false,
        progress: null,
        detail: stuck
          ? STUCK_ENGINE
          : cancelled
            ? 'Подбор отменён. Движок остановлен.'
            : timedOut
              ? autoTotal
                ? `Автоподбор не уложился в ${Math.round(Number(timedOutAfterMs) / 60000)} мин (проверено ${autoChecked} из ${autoTotal} вариантов). Движок остановлен. ${AUTO_ADVICE}`
                : `Не удалось подобрать стратегию за ${Math.round(Number(timedOutAfterMs) / 1000)} с. Движок остановлен.`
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
  /** Order of the strategies: the one found for this computer first, then the built-in ones, the last working first. */
  private orderEntries(strategies: Strategy[]): Array<{ strategy: Strategy; launch?: GeneratedLaunch }> {
    const last = this.preferences.lastStrategy;
    const builtins = [...strategies].sort((a, b) => Number(b.id === last) - Number(a.id === last));
    const entries: Array<{ strategy: Strategy; launch?: GeneratedLaunch }> = builtins.map((strategy) => ({ strategy }));
    const generated = this.generated;
    if (!generated) return entries;
    entries.unshift({
      strategy: { id: generated.id, name: generated.name, args: [] },
      launch: {
        name: generated.name,
        args: generated.args,
        ...(generated.httpArgs?.length ? { httpArgs: generated.httpArgs } : {}),
        ...(generated.quicArgs?.length ? { quicArgs: generated.quicArgs } : {}),
      },
    });
    return entries;
  }
  /**
   * The same decisive requests with no engine running. The journal then shows what the bare network does (a reset, a
   * timeout, a fake DNS answer); if the services open without any bypass, a failing candidate means the engine itself
   * breaks the traffic.
   */
  private async logBaseline(signal: AbortSignal, plan: ServicePlan): Promise<ProbeReport | undefined> {
    try {
      if (this.deps.engine.isRunning()) return;
      const base = await this.deps.probe(signal, plan, 'web', { failFast: false, includeControls: true });
      this.log(`Проверка без обхода (движок остановлен): ${base.results.map(describeProbe).join(' | ')}`);
      if (base.ok)
        this.log(
          'Внимание: без обхода сервисы открываются. Если кандидаты не подходят, мешает сам движок или его перехват трафика (другой VPN, антивирус, драйвер).',
        );
      return base;
    } catch (error) {
      if (signal.aborted) throw abortError();
      this.log(`Проверка без обхода не выполнена: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  private settle(signal: AbortSignal, confirmedMs?: number): Promise<void> {
    // A pause only has to cover the engine's own start-up; an engine that said it is ready needs just a moment.
    const ms =
      confirmedMs !== undefined
        ? Math.min(confirmedMs, this.deps.autoSettleMs ?? Infinity)
        : (this.deps.autoSettleMs ?? AUTO_STRATEGY_SETTLE_MS);
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        done();
        reject(abortError());
      };
      const timer = setTimeout(() => {
        done();
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  private async savePreferences(): Promise<void> {
    await this.deps
      .writePreferences({ ...this.preferences, generatedStrategy: this.generated })
      .catch((error: unknown) => {
        this.log(`Не удалось сохранить настройки: ${error instanceof Error ? error.message : String(error)}`);
      });
  }
  /** Forgets the strategy found by the automatic search; a new selection starts if it was the one in use. */
  async resetGeneratedStrategy(): Promise<ZapretState> {
    const generated = this.generated;
    if (!generated) return this.getState();
    const inUse = this.state.phase === 'on' && this.preferences.lastStrategy === generated.id;
    this.generated = null;
    if (this.preferences.lastStrategy === generated.id) this.preferences = { ...this.preferences, lastStrategy: null };
    await this.savePreferences();
    this.publish({ ...this.state, generatedStrategy: null });
    return inUse ? this.restart() : this.getState();
  }
  private disable(persist: boolean): Promise<ZapretState> {
    if (this.action) {
      this.controller?.abort();
      return this.action.then(async () => {
        // The user may have switched protection back on while the aborted selection was winding down:
        // stop without saving "off" and start again, like restart() does.
        if (persist && this.wantEnabled && !this.closed && !this.shuttingDown) {
          await this.finishDisable(false);
          return this.wantEnabled ? this.enable() : this.finishDisable(true);
        }
        return this.finishDisable(persist);
      });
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
    await this.savePreferences();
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
      // A process that survived the kill must not be reported as stopped.
      const stuck = this.deps.engine.isRunning();
      this.publish({
        ...this.state,
        phase: stuck ? 'error' : 'off',
        enabled: false,
        progress: null,
        detail: stuck ? STUCK_ENGINE : 'Защита выключена.',
      });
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
