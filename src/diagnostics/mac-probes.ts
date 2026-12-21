import { PROBE_MAX_BODY_BYTES, PROBE_TIMEOUT_MS, type ProbeTarget } from '../shared/config';
import { normalizeDomain } from '../shared/domains';
import { networkAdapterPresent, runServiceProbes, type ProbeOptions, type ProbePlan } from './probes';

/** Transport is supplied by the isolated Electron session with a fixed local SOCKS5 proxy. */
export async function macWebProbe(
  target: ProbeTarget,
  signal: AbortSignal,
  request: (url: string, init: RequestInit) => Promise<Response>,
  timeoutMs = PROBE_TIMEOUT_MS,
) {
  signal.throwIfAborted();
  const fail = (detail: string) => ({ ok: false, detail });
  const host = normalizeDomain(target.hostname);
  const path = target.path ?? '/';
  if (!host.ok || host.domain !== target.hostname || !/^\/[\x21-\x7e]*$/.test(path))
    return fail('Недопустимый адрес проверки.');
  const url = new URL(`${target.scheme === 'http' ? 'http' : 'https'}://${host.domain}${path}`);
  const abort = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await request(url.href, {
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      signal: abort,
    });
    reader = response.body?.getReader();
    const status = response.status;
    if (target.reachOnly) return { ok: status >= 100 && status < 600, detail: `HTTP ${status}` };
    if (
      !response.ok ||
      !response.headers.get('content-type')?.toLowerCase().includes('text/html') ||
      !reader ||
      !target.primary
    )
      return fail(`Страница не подтверждена (HTTP ${status}).`);
    const decoder = new TextDecoder();
    let remaining = PROBE_MAX_BODY_BYTES;
    let html = '';
    while (remaining > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= value.byteLength;
      if (target.primary.test(html)) return { ok: true, detail: `HTTP ${status}, заголовок страницы подтверждён.` };
    }
    return fail('Заголовок страницы не совпадает.');
  } catch {
    signal.throwIfAborted();
    return fail(abort.aborted ? 'Сервис не ответил вовремя.' : 'Не удалось открыть страницу через SOCKS5.');
  } finally {
    // Electron may finish cancelling the response after the next probe is ready to start.
    void reader?.cancel().catch(() => undefined);
  }
}

export function probeMacServices(
  signal: AbortSignal,
  plan: ProbePlan,
  request: (url: string, init: RequestInit) => Promise<Response>,
  options: ProbeOptions = {},
) {
  return runServiceProbes(
    signal,
    ({ target }, abort, timeoutMs) => macWebProbe(target, abort, request, timeoutMs),
    networkAdapterPresent,
    plan,
    'web',
    { timeoutMs: options.timeoutMs, failFast: options.failFast },
  );
}
