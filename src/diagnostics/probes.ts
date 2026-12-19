import { execFile } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {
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
type Transport = (job: Job, signal: AbortSignal) => Promise<Outcome>;

function abortError(): Error {
  return Object.assign(new Error('Проверка отменена'), { name: 'AbortError' });
}

/** Exported for tests. */
export function httpProbe(job: Job, signal: AbortSignal): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    let finished = false;
    const done = (outcome: Outcome) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      request.destroy();
      resolve(outcome);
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
    request.on('error', () =>
      done({ ok: false, detail: 'Не удалось установить проверенное TLS-соединение или получить ответ.' }),
    );
    const timer = setTimeout(
      () => done({ ok: false, detail: 'Неопределённо: истекло время ожидания.' }),
      PROBE_TIMEOUT_MS,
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
): Promise<ProbeReport> {
  if (signal.aborted) throw abortError();
  const jobs: Job[] =
    mode === 'web'
      ? plan.targets
          .filter((target) => target.decisive && !target.pingOnly)
          .map((target) => ({ target, protocol: target.scheme === 'http' ? 'HTTP' : 'HTTPS' }))
      : plan.targets.flatMap(jobsFor);
  const results: ProbeResult[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (!signal.aborted) {
      const index = next++;
      if (index >= jobs.length) return;
      const job = jobs[index];
      const started = Date.now();
      let outcome: Outcome;
      try {
        outcome = await transport(job, signal);
      } catch (error) {
        if (signal.aborted || (error as Error)?.name === 'AbortError') throw abortError();
        outcome = { ok: false, detail: 'Неопределённо: ошибка проверки.' };
      }
      if (signal.aborted) throw abortError();
      results[index] = {
        serviceId: job.target.serviceId,
        service: job.target.service,
        decisive: job.target.decisive === true,
        target: job.target.hostname,
        protocol: job.protocol,
        ok: outcome.ok,
        latencyMs: outcome.ok ? Date.now() - started : null,
        detail: outcome.detail,
      };
    }
    throw abortError();
  };
  await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, jobs.length) }, worker));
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
): Promise<ProbeReport> {
  return runServiceProbes(
    signal,
    (job, abortSignal) => (job.protocol === 'ping' ? pingProbe(job, abortSignal) : httpProbe(job, abortSignal)),
    networkAdapterPresent,
    plan,
    mode,
  );
}
