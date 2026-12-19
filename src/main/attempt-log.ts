import type { ProbeResult } from '../shared/contracts';

/** One decisive request in a log line: "discord.com HTTPS: ok 412 мс" or "…: ошибка 1503 мс (причина)". */
export function describeProbe(result: ProbeResult): string {
  const time = result.elapsedMs ?? result.latencyMs;
  const head = `${result.target} ${result.protocol}`;
  return result.ok
    ? `${head}: ok${time != null ? ` ${time} мс` : ''}`
    : `${head}: нет${time ? ` за ${time} мс` : ''} — ${result.detail}`;
}

/** The requests that decide a verdict; the supplementary ones only add noise to a per-candidate line. */
export const decisiveOf = (results: readonly ProbeResult[]): ProbeResult[] =>
  results.filter((result) => result.decisive);

export interface AttemptSummary {
  /** "3 из 160" style position, or empty. */
  position: string;
  name: string;
  args: readonly string[];
  /** Time to start the engine (including its readiness), in ms. */
  startMs: number | null;
  /** True when the engine's own readiness line was seen. */
  ready: boolean | null;
  /** Time spent in the probes, in ms. */
  probeMs: number | null;
  results: readonly ProbeResult[];
  /** Why there was no verdict from probes: the engine did not start or died. */
  error?: string;
  ok: boolean;
  totalMs: number;
}

/** One journal line per candidate: its arguments, how the engine started, what each key request returned, the verdict. */
export function formatAttempt(summary: AttemptSummary): string {
  const parts = [
    `[${summary.position}] «${summary.name}»`,
    summary.args.length ? `аргументы: ${summary.args.join(' ')}` : null,
    summary.startMs != null
      ? `запуск ${summary.startMs} мс${summary.ready === false ? ' (готовность не подтверждена)' : ''}`
      : null,
    summary.error ? `ошибка: ${summary.error}` : null,
    ...decisiveOf(summary.results).map(
      (r) => describeProbe(r) + (r.domainStrategy ? ' (' + r.domainStrategy + ')' : ''),
    ),
    summary.probeMs != null ? `пробы ${summary.probeMs} мс` : null,
    `итог: ${summary.ok ? 'ПОДОШЛА' : 'не подошла'}, всего ${summary.totalMs} мс`,
  ];
  return parts.filter(Boolean).join(' | ');
}

/** "около 3 ч 10 мин", "около 7 мин"; empty when under two minutes (no estimate worth showing). */
export function formatRemaining(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 2) return '';
  const hours = Math.floor(minutes / 60);
  return `около ${hours ? `${hours} ч ${minutes % 60} мин` : `${minutes} мин`}`;
}
