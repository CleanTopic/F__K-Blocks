import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {
  CONTROL_SERVICE_ID,
  PROBE_CONCURRENCY,
  PROBE_MAX_BODY_BYTES,
  PROBE_TARGETS,
  PROBE_TIMEOUT_MS,
  type ProbeTarget,
} from '../shared/config';
import type { ProbeReport, ProbeResult } from '../shared/contracts';
import { allServicesAvailable, isDecisiveProbe } from '../shared/availability';
import { normalizeDomain } from '../shared/domains';
import type { CheckedService } from '../shared/service-plan';

type Protocol = 'HTTPS' | 'HTTP' | 'HTTP/1.1' | 'TLS 1.2' | 'TLS 1.3' | 'ping';
type Job = { target: ProbeTarget; protocol: Protocol };
type Outcome = { ok: boolean; detail: string };
type Transport = (job: Job, signal: AbortSignal, timeoutMs: number) => Promise<Outcome>;

/** Options of one probe run. */
export interface ProbeOptions {
  /** Confirm each decisive page without the optional TLS, ping and control probes. */
  confirmOnly?: boolean;
  /** Per-request timeout; defaults to PROBE_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Measure control hosts once during the no-engine baseline. */
  includeControls?: boolean;
  /** Stop the remaining requests as soon as one decisive request fails (the verdict can no longer become "ok"). */
  failFast?: boolean;
}

const PRIVATE_V4 = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./];
/** Addresses a public site never resolves to: a sign of DNS spoofing by the provider or a local filter. */
export function isBogonAddress(address: string): boolean {
  return PRIVATE_V4.some((pattern) => pattern.test(address)) || address === '::' || address === '::1';
}

function abortError(): Error {
  return Object.assign(new Error('Проверка отменена'), { name: 'AbortError' });
}

/** Exported for tests. */
export function httpProbe(job: Job, signal: AbortSignal, timeoutMs: number = PROBE_TIMEOUT_MS): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    let finished = false;
    let address = '';
    let stage = 'DNS';
    /** The failure reason that matters for a log: the address the name resolved to and what the socket reported. */
    const where = () => {
      if (!address) return '';
      return ` [${address}${isBogonAddress(address) ? ', похоже на подмену DNS' : ''}]`;
    };
    const done = (outcome: Outcome) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      request.destroy();
      resolve(outcome.ok ? outcome : { ...outcome, detail: `${outcome.detail}${where()}` });
    };
    const onAbort = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      request.destroy();
      reject(abortError());
    };
    const version = job.protocol === 'TLS 1.2' ? 'TLSv1.2' : job.protocol === 'TLS 1.3' ? 'TLSv1.3' : undefined;
    const plain = job.target.scheme === 'http';
    // Custom (user-supplied) targets: the host must be a strictly valid domain and the request path
    // plain printable ASCII. The port is never taken from data: 80 for http, 443 for https.
    const custom = job.target.reachOnly === true;
    const normalized = custom ? normalizeDomain(job.target.hostname) : null;
    if (normalized && (!normalized.ok || normalized.domain !== job.target.hostname)) {
      resolve({ ok: false, detail: 'Недопустимый адрес проверки.' });
      return;
    }
    const requestPath = custom && /^\/[\x21-\x7e]*$/.test(job.target.path ?? '') ? job.target.path! : '/';
    const transport = plain ? http : https;
    const request = transport.request(
      {
        hostname: job.target.hostname,
        port: plain ? 80 : 443,
        path: requestPath,
        method: 'GET',
        agent: false,
        ...(plain ? {} : { minVersion: version, maxVersion: version }),
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: 'text/html,*/*;q=0.1',
          'Accept-Encoding': 'identity',
          Connection: 'close',
        },
      },
      (response) => {
        stage = 'чтение ответа HTTP';
        const status = response.statusCode ?? 0;
        if (custom) {
          // Any HTTP answer proves the connection passes DPI; redirects and errors are the site's own business.
          done(
            status >= 100 && status < 600
              ? { ok: true, detail: `Сервер ответил (HTTP ${status}).` }
              : { ok: false, detail: 'Сервер ответил без корректного статуса.' },
          );
          return;
        }
        if (status < 200 || status >= 300) {
          const detail =
            status >= 400 && status < 600
              ? `Ошибка HTTP ${status}. Сервис не подтвердил доступность.`
              : `Неопределённо: HTTP ${status || 'без статуса'}, перенаправления не подтверждают доступность.`;
          done({ ok: false, detail });
          return;
        }
        if (!job.target.primary) {
          done({ ok: true, detail: `Защищённое соединение, HTTP ${status}.` });
          return;
        }
        const contentType = String(response.headers['content-type'] ?? '').toLowerCase();
        if (!contentType.includes('text/html')) {
          done({ ok: false, detail: `Неопределённо: HTTP ${status}, получен неожиданный тип содержимого.` });
          return;
        }
        let html = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          html += chunk;
          if (job.target.primary!.test(html))
            done({ ok: true, detail: `HTTP ${status}, проверена сигнатура страницы.` });
          else if (Buffer.byteLength(html) >= PROBE_MAX_BODY_BYTES)
            done({ ok: false, detail: 'Неопределённо: сигнатура страницы не найдена в начальном фрагменте ответа.' });
        });
        response.on('end', () => done({ ok: false, detail: 'Неопределённо: сигнатура страницы сервиса не найдена.' }));
        response.on('error', () => done({ ok: false, detail: 'Ошибка чтения ответа сервиса.' }));
      },
    );
    request.on('socket', (socket) => {
      socket.once('lookup', (error, ip) => {
        if (!error && typeof ip === 'string') {
          address = ip;
          stage = 'подключение TCP';
        }
      });
      socket.once('connect', () => {
        address = socket.remoteAddress ?? address;
        stage = plain ? 'заголовки HTTP' : 'рукопожатие TLS';
      });
      if (!plain)
        socket.once('secureConnect', () => {
          stage = 'заголовки HTTP';
        });
    });
    request.on('error', (error: NodeJS.ErrnoException) =>
      done({
        ok: false,
        detail: `Не удалось установить проверенное TLS-соединение или получить ответ${error.code ? ` (${error.code})` : ''}.`,
      }),
    );
    const timer = setTimeout(
      () => done({ ok: false, detail: `Неопределённо: истекло время ожидания (${timeoutMs} мс), этап — ${stage}.` }),
      timeoutMs,
    );
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else request.end();
  });
}

function pingProbe(job: Job, signal: AbortSignal): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    if (process.platform !== 'win32' || !process.env.SystemRoot) {
      resolve({ ok: false, detail: 'Неопределённо: проверка ping доступна только в Windows.' });
      return;
    }
    let cancelled = false;
    const ping = path.win32.join(process.env.SystemRoot, 'System32', 'PING.EXE');
    const child = execFile(
      ping,
      ['-n', '1', '-w', String(PROBE_TIMEOUT_MS - 500), job.target.hostname],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 },
      (error, stdout) => {
        signal.removeEventListener('abort', onAbort);
        if (cancelled) {
          reject(abortError());
          return;
        }
        resolve(
          error || !/\bTTL\s*[=:]\s*\d+/i.test(stdout)
            ? { ok: false, detail: 'Неопределённо: ping не ответил или недоступен.' }
            : { ok: true, detail: 'Получен ответ ping.' },
        );
      },
    );
    const onAbort = () => {
      cancelled = true;
      child.kill();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

export function networkAdapterPresent(): boolean {
  try {
    return Object.values(os.networkInterfaces()).some((entries) => entries?.some((entry) => !entry.internal));
  } catch {
    return true;
  } // Failure to enumerate interfaces is not evidence of being offline.
}

export interface ProbePlan {
  targets: readonly ProbeTarget[];
  /** Services that must all be available; empty means nothing can be confirmed. */
  checked: readonly CheckedService[];
}

/** Built-in default: Discord and YouTube with the fixed target list. */
export const DEFAULT_PROBE_PLAN: ProbePlan = {
  targets: PROBE_TARGETS,
  checked: [
    { id: 'discord', name: 'Discord' },
    { id: 'youtube', name: 'YouTube' },
  ],
};

const jobsFor = (target: ProbeTarget): Job[] => {
  if (target.pingOnly) return [{ target, protocol: 'ping' }];
  if (target.reachOnly) return [{ target, protocol: 'HTTP/1.1' }];
  return (['HTTP/1.1', 'TLS 1.2', 'TLS 1.3', 'ping'] as Protocol[]).map((protocol) => ({ target, protocol }));
};

/** Injectable transport lets tests exercise scoring, errors and cancellation without traffic. */
export async function runServiceProbes(
  signal: AbortSignal,
  transport: Transport,
  adapterPresent: () => boolean,
  plan: ProbePlan = DEFAULT_PROBE_PLAN,
  mode: 'full' | 'web' = 'full',
  options: ProbeOptions = {},
): Promise<ProbeReport> {
  if (signal.aborted) throw abortError();
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS;
  const jobs: Job[] =
    mode === 'web'
      ? plan.targets
          .filter(
            (target) =>
              !target.pingOnly &&
              (target.decisive || (options.includeControls && target.serviceId === CONTROL_SERVICE_ID)),
          )
          .map((target) => ({ target, protocol: target.scheme === 'http' ? 'HTTP' : 'HTTPS' }))
      : options.confirmOnly
        ? plan.targets
            .filter((target) => target.decisive && !target.pingOnly)
            .map((target) => ({ target, protocol: 'HTTP/1.1' }))
        : plan.targets.flatMap(jobsFor);
  // Requests run under a local signal so a failed decisive request can cancel the others without being
  // mistaken for the caller's cancellation.
  const local = new AbortController();
  const relay = () => local.abort();
  signal.addEventListener('abort', relay, { once: true });
  const results: ProbeResult[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (!signal.aborted && !local.signal.aborted) {
      const index = next++;
      if (index >= jobs.length) return;
      const job = jobs[index];
      const started = Date.now();
      let outcome: Outcome;
      try {
        outcome = await transport(job, local.signal, timeoutMs);
      } catch (error) {
        if (signal.aborted) throw abortError();
        outcome =
          (error as Error)?.name === 'AbortError'
            ? { ok: false, detail: 'Не дожидались ответа: другой ключевой запрос уже не прошёл.' }
            : { ok: false, detail: 'Неопределённо: ошибка проверки.' };
      }
      if (signal.aborted) throw abortError();
      const elapsedMs = Date.now() - started;
      results[index] = {
        serviceId: job.target.serviceId,
        service: job.target.service,
        decisive: job.target.decisive === true,
        target: job.target.hostname,
        protocol: job.protocol,
        ok: outcome.ok,
        latencyMs: outcome.ok ? elapsedMs : null,
        elapsedMs,
        detail: outcome.detail,
      };
      if (options.failFast && !outcome.ok && job.target.decisive) local.abort();
    }
    // The loop ends by cancellation: the caller's, or the fail-fast one (the unfinished jobs stay unanswered).
    if (signal.aborted) throw abortError();
  };
  try {
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, jobs.length) }, worker));
  } finally {
    signal.removeEventListener('abort', relay);
  }
  // Jobs that were not started or were cut short.
  jobs.forEach((job, index) => {
    results[index] ??= {
      serviceId: job.target.serviceId,
      service: job.target.service,
      decisive: job.target.decisive === true,
      target: job.target.hostname,
      protocol: job.protocol,
      ok: false,
      latencyMs: null,
      elapsedMs: 0,
      detail: 'Не дожидались ответа: другой ключевой запрос уже не прошёл.',
    };
  });
  const checkedIds = plan.checked.map((service) => service.id);
  const available = checkedIds.filter((id) => allServicesAvailable(results, [id]));
  const allAvailable = allServicesAvailable(results, checkedIds);
  const supplementary = results.filter((result) => !isDecisiveProbe(result));
  // An empty supplementary set must not divide by zero (NaN would leak into the UI).
  const supplementaryShare = supplementary.length
    ? supplementary.filter((result) => result.ok).length / supplementary.length
    : 0;
  const decisiveShare = checkedIds.length ? available.length / checkedIds.length : 0;
  const score = Math.round(60 * decisiveShare + 40 * supplementaryShare);
  const offline = !adapterPresent() && !results.some((result) => result.ok);
  const names = plan.checked.map((service) => service.name).join(', ');
  return {
    ok: allAvailable,
    score,
    offline,
    summary:
      mode === 'web' && allAvailable
        ? `Сайты отвечают через прокси (${names}). Видео и звонки нужно проверить отдельно.`
        : offline
          ? 'Сетевой интерфейс не обнаружен, ответы от контрольных адресов не получены.'
          : !checkedIds.length
            ? 'Нет включённых сервисов для проверки.'
            : allAvailable
              ? `Доступны все проверяемые сервисы: ${names}. Работа видео и голосовой связи отдельно не проверена.`
              : `Доступность сервисов (${names}) полностью не подтверждена. Ошибки и ограничения указаны в результатах.`,
    results,
  };
}

/** Uses only the planned targets and system networking, without shell scripts or downloaded code. */
export function probeServices(
  signal: AbortSignal,
  plan: ProbePlan = DEFAULT_PROBE_PLAN,
  mode: 'full' | 'web' = 'full',
  options: ProbeOptions = {},
): Promise<ProbeReport> {
  return runServiceProbes(
    signal,
    (job, abortSignal, timeoutMs) =>
      job.protocol === 'ping' ? pingProbe(job, abortSignal) : httpProbe(job, abortSignal, timeoutMs),
    networkAdapterPresent,
    plan,
    mode,
    options,
  );
}
