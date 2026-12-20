import { request } from 'node:http';

/** Tiny captive-portal endpoints: they answer 204 to anyone, from any country. Two, so one blocked host is not an outage. */
const TARGETS = ['http://cp.cloudflare.com/generate_204', 'http://www.gstatic.com/generate_204'];

export interface ProbeProxy {
  port: number;
  username: string;
  password: string;
}

// Each sing-box start creates a fresh proxy object, so preference cannot cross sessions.
const preferred = new WeakMap<ProbeProxy, string>();

function ask(target: string, proxy: ProbeProxy | undefined, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const url = new URL(target);
    const req = request(
      proxy
        ? {
            host: '127.0.0.1',
            port: proxy.port,
            path: target,
            headers: {
              Host: url.host,
              'Proxy-Authorization': `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`,
            },
          }
        : { host: url.hostname, path: url.pathname },
      (res) => {
        clearTimeout(deadline);
        if (res.statusCode === 204) res.resume();
        else res.destroy();
        resolve(res.statusCode === 204);
      },
    );
    // Socket inactivity timeouts miss stalled DNS and slowly trickling headers.
    const deadline = setTimeout(() => {
      req.destroy();
      resolve(false);
    }, timeoutMs);
    req.once('error', () => {
      clearTimeout(deadline);
      resolve(false);
    });
    req.end();
  });
}

/**
 * True when the tunnel carries traffic. With `proxy` the request goes through sing-box's local probe inbound (which
 * always routes to the VLESS server, whatever the routing mode); without it the request is plain, which is right for
 * AmneziaWG where the whole system uses the tunnel.
 */
export async function probeTunnel(proxy?: ProbeProxy, timeoutMs = 8000): Promise<boolean> {
  const targets = proxy && preferred.get(proxy) === TARGETS[1] ? [TARGETS[1], TARGETS[0]] : TARGETS;
  for (const target of targets) {
    if (await ask(target, proxy, timeoutMs)) {
      if (proxy) preferred.set(proxy, target);
      return true;
    }
  }
  return false;
}
