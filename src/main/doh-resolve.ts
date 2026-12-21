import { request } from 'node:https';

/**
 * Where the address of the VPN server is asked when Windows DNS is closed (strict DNS blocks ports 53 and 853 outside
 * the tunnel). Both are reached by their IP address on port 443, so no name has to be resolved to ask. The server's
 * name goes to one of them in an encrypted request: that is the price of reconnecting a server given by name while
 * the tunnel is down.
 */
export const DOH_SERVERS = [
  { address: '1.1.1.1', path: '/dns-query' },
  { address: '8.8.8.8', path: '/resolve' },
] as const;

/** One DNS-over-HTTPS JSON query; resolves with the response body. */
export type DohFetch = (server: (typeof DOH_SERVERS)[number], name: string) => Promise<string>;

export const fetchDoh: DohFetch = (server, name) =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        host: server.address,
        port: 443,
        path: `${server.path}?name=${encodeURIComponent(name)}&type=A`,
        headers: { accept: 'application/dns-json' },
        timeout: 5000,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 64 * 1024) req.destroy(new Error('response too large'));
          else chunks.push(chunk);
        });
        response.on('end', () =>
          response.statusCode === 200
            ? resolve(Buffer.concat(chunks).toString('utf8'))
            : reject(new Error(`status ${response.statusCode}`)),
        );
        response.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });

/** The first IPv4 address (record type 1) of a DNS JSON answer, or null. */
export function firstAddress(body: string): string | null {
  try {
    const answers = (JSON.parse(body) as { Answer?: { type?: unknown; data?: unknown }[] }).Answer;
    for (const record of answers ?? [])
      if (record.type === 1 && typeof record.data === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(record.data))
        return record.data;
  } catch {
    /* not JSON */
  }
  return null;
}

export async function resolveViaDoh(name: string, fetch: DohFetch = fetchDoh): Promise<string> {
  for (const server of DOH_SERVERS) {
    const address = await fetch(server, name).then(firstAddress, () => null);
    if (address) return address;
  }
  throw new Error('Не удалось определить адрес сервера VPN. Проверьте DNS или выберите другой сервер.');
}
