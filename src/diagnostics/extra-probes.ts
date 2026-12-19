/**
 * Probes of the plain-HTTP and QUIC parts of the automatic search. The ordinary service probes (probes.ts) check
 * HTTPS; these two answer "does a request over port 80 / over QUIC get through" for the HTTP and QUIC stages.
 *
 * - HTTP: GET / over TCP port 80 to the built-in services (they answer with a redirect to HTTPS) and to custom
 *   services that were given an http:// address. Like blockcheck2 this does not count a foreign redirect (a block
 *   page injected by the provider) or an error status as success.
 * - QUIC: one real client Initial for www.youtube.com over UDP 443, see quic.ts.
 *
 * No shell, no downloaded code, no user input beyond hosts that were already validated as domains.
 */
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import http from 'node:http';
import { HTTP_PROBE_HOSTS, PROBE_TIMEOUT_MS, QUIC_PROBE_HOST } from '../shared/config';
import { isSameOrSubdomain, normalizeDomain } from '../shared/domains';
import type { ServicePlan } from '../shared/service-plan';
import { buildClientInitial, isAnswerToInitial } from './quic';

export type ExtraProtocol = 'http' | 'quic';

export interface ExtraProbeOutcome {
  /** False when there is nothing to probe (no matching service is enabled): the stage is skipped. */
  applicable: boolean;
  ok: boolean;
  detail: string;
}

interface HttpTarget {
  host: string;
  path: string;
}

/** Plain-HTTP targets of a plan: built-in services with a known host, and custom services given an http:// URL. */
export function httpTargets(plan: Pick<ServicePlan, 'checked' | 'targets'>): HttpTarget[] {
  const targets = new Map<string, HttpTarget>();
  for (const service of plan.checked) {
    const host = HTTP_PROBE_HOSTS[service.id];
    if (host) targets.set(host, { host, path: '/' });
  }
  for (const target of plan.targets) {
    if (target.scheme !== 'http' || !target.reachOnly || targets.has(target.hostname)) continue;
    const normalized = normalizeDomain(target.hostname);
    if (!normalized.ok || normalized.domain !== target.hostname) continue;
    targets.set(target.hostname, {
      host: target.hostname,
      path: /^\/[\x21-\x7e]*$/.test(target.path ?? '') ? target.path! : '/',
    });
  }
  return [...targets.values()];
}

/** Is the redirect target the same site (or its www / parent domain) as the requested host? */
export function isSameSiteRedirect(location: string, host: string): boolean {
  let target: URL;
  try {
    target = new URL(location, `http://${host}/`);
  } catch {
    return false;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
  const strip = (name: string) => name.toLowerCase().replace(/^www\./, '');
  const a = strip(target.hostname);
  const b = strip(host);
  return isSameOrSubdomain(a, b) || isSameOrSubdomain(b, a);
}

export type HttpAnswer = { status: number; location?: string };

/** Verdict on the answer to a plain GET / request: success or redirect to the same site; nothing else. */
export function judgeHttpAnswer(answer: HttpAnswer, host: string): { ok: boolean; detail: string } {
  const { status, location } = answer;
  if (status >= 200 && status < 300) return { ok: true, detail: `HTTP ${status}.` };
  if (status >= 300 && status < 400)
    return location && isSameSiteRedirect(location, host)
      ? { ok: true, detail: `Перенаправление HTTP ${status} на тот же сайт.` }
      : { ok: false, detail: `Перенаправление HTTP ${status} на посторонний адрес: похоже на подмену провайдера.` };
  return { ok: false, detail: `Ответ HTTP ${status || 'без статуса'} не подтверждает доступность.` };
}

type HttpGet = (target: HttpTarget, signal: AbortSignal) => Promise<HttpAnswer | null>;
type QuicProbe = (host: string, signal: AbortSignal) => Promise<boolean>;

/** GET over port 80; null when the connection failed, was reset or timed out. */
const defaultHttpGet: HttpGet = (target, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    let finished = false;
    const finish = (value: HttpAnswer | null, error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      request.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const onAbort = () => finish(null, abortError());
    const request = http.request(
      {
        hostname: target.host,
        port: 80,
        path: target.path,
        method: 'GET',
        agent: false,
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: '*/*', 'Accept-Encoding': 'identity', Connection: 'close' },
      },
      (response) => {
        const location = response.headers.location;
        finish({ status: response.statusCode ?? 0, ...(typeof location === 'string' ? { location } : {}) });
      },
    );
    request.on('error', () => finish(null));
    const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    request.end();
  });

function abortError(): Error {
  return Object.assign(new Error('Проверка отменена'), { name: 'AbortError' });
}

/** Offsets (ms) at which the Initial is sent: UDP may lose a datagram; a real client retransmits like this. */
const QUIC_SEND_SCHEDULE_MS = [0, 350, 1000, 2000] as const;

/** Sends a client Initial several times and waits for a packet that answers it. */
const defaultQuicProbe: QuicProbe = async (host, signal) => {
  if (signal.aborted) throw abortError();
  const { address } = await dns.lookup(host, { family: 4 });
  if (signal.aborted) throw abortError();
  const { packet, scid } = buildClientInitial(host);
  return new Promise<boolean>((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const timers: NodeJS.Timeout[] = [];
    const finish = (value: boolean | Error) => {
      timers.forEach(clearTimeout);
      signal.removeEventListener('abort', onAbort);
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      if (value instanceof Error) reject(value);
      else resolve(value);
    };
    const onAbort = () => finish(abortError());
    socket.on('error', () => finish(false));
    socket.on('message', (message, remote) => {
      if (remote.address === address && remote.port === 443 && isAnswerToInitial(message, scid)) finish(true);
    });
    signal.addEventListener('abort', onAbort, { once: true });
    timers.push(setTimeout(() => finish(false), PROBE_TIMEOUT_MS));
    const send = () => socket.send(packet, 443, address, (error) => error && finish(false));
    for (const delay of QUIC_SEND_SCHEDULE_MS) timers.push(setTimeout(send, delay));
  });
};

export interface ExtraTransports {
  httpGet?: HttpGet;
  quic?: QuicProbe;
}

/**
 * Probes one protocol with the current network and engine state.
 * HTTP succeeds when every target answers; QUIC when the Initial is answered. A stage with no matching service
 * is not applicable.
 */
export async function probeExtra(
  protocol: ExtraProtocol,
  signal: AbortSignal,
  plan: Pick<ServicePlan, 'checked' | 'targets'>,
  transports: ExtraTransports = {},
): Promise<ExtraProbeOutcome> {
  if (protocol === 'quic') {
    if (!plan.checked.some((service) => service.id === 'youtube'))
      return { applicable: false, ok: false, detail: 'YouTube не проверяется: QUIC не нужен.' };
    let answered = false;
    try {
      answered = await (transports.quic ?? defaultQuicProbe)(QUIC_PROBE_HOST, signal);
    } catch (error) {
      if (signal.aborted || (error as Error)?.name === 'AbortError') throw abortError();
    }
    return {
      applicable: true,
      ok: answered,
      detail: answered ? 'QUIC: сервер ответил на первый пакет.' : 'QUIC: ответа на первый пакет нет.',
    };
  }
  const targets = httpTargets(plan);
  if (!targets.length) return { applicable: false, ok: false, detail: 'Нет адресов для проверки HTTP.' };
  const get = transports.httpGet ?? defaultHttpGet;
  const verdicts = await Promise.all(
    targets.map(async (target) => {
      let answer: HttpAnswer | null = null;
      try {
        answer = await get(target, signal);
      } catch (error) {
        if (signal.aborted || (error as Error)?.name === 'AbortError') throw abortError();
      }
      return answer
        ? { host: target.host, ...judgeHttpAnswer(answer, target.host) }
        : { host: target.host, ok: false, detail: 'Нет ответа (сброс соединения или тайм-аут).' };
    }),
  );
  const failed = verdicts.filter((verdict) => !verdict.ok);
  return {
    applicable: true,
    ok: failed.length === 0,
    detail: failed.length
      ? failed.map((verdict) => `${verdict.host}: ${verdict.detail}`).join(' ')
      : 'HTTP: все адреса ответили.',
  };
}
