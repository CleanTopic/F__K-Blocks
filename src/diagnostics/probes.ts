import { execFile } from 'node:child_process';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

export interface ProbeResult {
  service: string;
  target: string;
  protocol: string;
  ok: boolean;
  latencyMs: number | null;
  detail: string;
}
export interface ProbeReport {
  ok: boolean;
  score: number;
  offline: boolean;
  summary: string;
  results: ProbeResult[];
}

type Target = { service: string; hostname: string; primary?: RegExp; pingOnly?: boolean };
type Protocol = 'HTTP/1.1' | 'TLS 1.2' | 'TLS 1.3' | 'ping';
type Job = { target: Target; protocol: Protocol };
type Outcome = { ok: boolean; detail: string };
type Transport = (job: Job, signal: AbortSignal) => Promise<Outcome>;

// Subset of the Flowseal standard target list, with no redirects or user input.
const targets: Target[] = [
  { service: 'Discord', hostname: 'discord.com', primary: /<title[^>]*>\s*discord\b/i },
  { service: 'Discord Gateway', hostname: 'gateway.discord.gg' },
  { service: 'Discord CDN', hostname: 'cdn.discordapp.com' },
  { service: 'Discord Updates', hostname: 'updates.discord.com' },
  { service: 'YouTube', hostname: 'www.youtube.com', primary: /<title[^>]*>\s*youtube\b/i },
  { service: 'YouTube Short', hostname: 'youtu.be' },
  { service: 'YouTube Image', hostname: 'i.ytimg.com' },
  { service: 'YouTube Video Redirect', hostname: 'redirector.googlevideo.com' },
  { service: 'Контроль Google', hostname: 'www.google.com' },
  { service: 'Контроль Cloudflare', hostname: 'www.cloudflare.com' },
  { service: 'Контроль DNS Cloudflare', hostname: '1.1.1.1', pingOnly: true },
  { service: 'Контроль DNS Google', hostname: '8.8.8.8', pingOnly: true },
];
const TIMEOUT_MS = 3000;
const CONCURRENCY = 6;
const MAX_BODY_BYTES = 64 * 1024;

function abortError(): Error {
  return Object.assign(new Error('Проверка отменена'), { name: 'AbortError' });
}

function httpProbe(job: Job, signal: AbortSignal): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    let finished = false;
    let timer: ReturnType<typeof setTimeout>;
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
    const request = https.request({
      hostname: job.target.hostname, port: 443, path: '/', method: 'GET', agent: false,
      minVersion: version, maxVersion: version,
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html,*/*;q=0.1', 'Accept-Encoding': 'identity', Connection: 'close' },
    }, (response) => {
      const status = response.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        const detail = status >= 400 && status < 600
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
        if (job.target.primary!.test(html)) done({ ok: true, detail: `HTTP ${status}, проверена сигнатура страницы.` });
        else if (Buffer.byteLength(html) >= MAX_BODY_BYTES) done({ ok: false, detail: 'Неопределённо: сигнатура страницы не найдена в начальном фрагменте ответа.' });
      });
      response.on('end', () => done({ ok: false, detail: 'Неопределённо: сигнатура страницы сервиса не найдена.' }));
      response.on('error', () => done({ ok: false, detail: 'Ошибка чтения ответа сервиса.' }));
    });
    request.on('error', () => done({ ok: false, detail: 'Не удалось установить проверенное TLS-соединение или получить ответ.' }));
    timer = setTimeout(() => done({ ok: false, detail: 'Неопределённо: истекло время ожидания.' }), TIMEOUT_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    else request.end();
  });
}

function pingProbe(job: Job, signal: AbortSignal): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError()); return; }
    if (process.platform !== 'win32' || !process.env.SystemRoot) {
      resolve({ ok: false, detail: 'Неопределённо: проверка ping доступна только в Windows.' });
      return;
    }
    let cancelled = false;
    const ping = path.win32.join(process.env.SystemRoot, 'System32', 'PING.EXE');
    const child = execFile(ping, ['-n', '1', '-w', String(TIMEOUT_MS - 500), job.target.hostname],
      { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 }, (error, stdout) => {
        signal.removeEventListener('abort', onAbort);
        if (cancelled) { reject(abortError()); return; }
        resolve(error || !/\bTTL\s*[=:]\s*\d+/i.test(stdout) ? { ok: false, detail: 'Неопределённо: ping не ответил или недоступен.' } : { ok: true, detail: 'Получен ответ ping.' });
      });
    const onAbort = () => { cancelled = true; child.kill(); };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function networkAdapterPresent(): boolean {
  try { return Object.values(os.networkInterfaces()).some((entries) => entries?.some((entry) => !entry.internal)); }
  catch { return true; } // Failure to enumerate interfaces is not evidence of being offline.
}

/** Injectable transport lets tests exercise scoring, errors and cancellation without traffic. */
export async function runServiceProbes(signal: AbortSignal, transport: Transport, adapterPresent: () => boolean): Promise<ProbeReport> {
  if (signal.aborted) throw abortError();
  const jobs: Job[] = targets.flatMap((target): Job[] => (target.pingOnly
    ? [{ target, protocol: 'ping' }]
    : (['HTTP/1.1', 'TLS 1.2', 'TLS 1.3', 'ping'] as Protocol[]).map((protocol) => ({ target, protocol }))));
  const results: ProbeResult[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (!signal.aborted) {
      const index = next++;
      if (index >= jobs.length) return;
      const job = jobs[index];
      const started = Date.now();
      let outcome: Outcome;
      try { outcome = await transport(job, signal); }
      catch (error) {
        if (signal.aborted || (error as Error)?.name === 'AbortError') throw abortError();
        outcome = { ok: false, detail: 'Неопределённо: ошибка проверки.' };
      }
      if (signal.aborted) throw abortError();
      results[index] = { service: job.target.service, target: job.target.hostname, protocol: job.protocol, ok: outcome.ok, latencyMs: outcome.ok ? Date.now() - started : null, detail: outcome.detail };
    }
    throw abortError();
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
  const primaryOk = (service: string) => results.some((result) => result.service === service && result.protocol === 'HTTP/1.1' && result.ok);
  const discord = primaryOk('Discord');
  const youtube = primaryOk('YouTube');
  const supplementary = results.filter((result) => !(result.protocol === 'HTTP/1.1' && (result.service === 'Discord' || result.service === 'YouTube')));
  const score = Math.round((discord ? 30 : 0) + (youtube ? 30 : 0) + 40 * supplementary.filter((result) => result.ok).length / supplementary.length);
  const offline = !adapterPresent() && !results.some((result) => result.ok);
  return {
    ok: discord && youtube,
    score,
    offline,
    summary: offline ? 'Сетевой интерфейс не обнаружен, ответы от контрольных адресов не получены.'
      : discord && youtube ? 'Страницы Discord и YouTube подтвердили доступность. Работа видео и голосовой связи отдельно не проверена.'
      : 'Доступность Discord и YouTube полностью не подтверждена. Ошибки и ограничения указаны в результатах.',
    results,
  };
}

/** Uses only fixed public targets and system networking, without shell scripts or downloaded code. */
export function probeServices(signal: AbortSignal): Promise<ProbeReport> {
  return runServiceProbes(signal, (job, abortSignal) => job.protocol === 'ping' ? pingProbe(job, abortSignal) : httpProbe(job, abortSignal), networkAdapterPresent);
}

/** One-target transport smoke check, intended for diagnostics development only. */
export function probeServiceSmoke(signal: AbortSignal): Promise<Outcome> {
  return httpProbe({ target: targets[0], protocol: 'HTTP/1.1' }, signal);
}
