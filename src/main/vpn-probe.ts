import { request } from 'node:http';

/** Tiny captive-portal endpoints: they answer 204 to anyone, from any country. Two, so one blocked host is not an outage. */
const TARGETS = ['http://cp.cloudflare.com/generate_204', 'http://www.gstatic.com/generate_204'];

export interface ProbeProxy {
  port: number;
  username: string;
  password: string;
}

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
        res.resume();
        resolve(res.statusCode === 204);
      },
    );
    req.setTimeout(timeoutMs, () => req.destroy());
    req.on('error', () => resolve(false));
    req.end();
  });
}

/**
 * True when the tunnel carries traffic. With `proxy` the request goes through sing-box's local probe inbound (which
 * always routes to the VLESS server, whatever the routing mode); without it the request is plain, which is right for
 * AmneziaWG where the whole system uses the tunnel.
 */
export async function probeTunnel(proxy?: ProbeProxy, timeoutMs = 8000): Promise<boolean> {
  for (const target of TARGETS) if (await ask(target, proxy, timeoutMs)) return true;
  return false;
}
