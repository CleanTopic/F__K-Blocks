import { it, expect } from 'vitest';
import { createServer, createConnection } from 'node:net';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { createFlowOwner } from './flow-owner';

it.runIf(process.platform === 'win32')(
  'matches only owned loopback TCP tuples and UDP bindings on Windows',
  async () => {
    const abort = new AbortController();
    const owner = await createFlowOwner([process.execPath.toUpperCase()], abort.signal);
    try {
      const unrelated = await createFlowOwner(['C:\\Apps\\Different.exe'], abort.signal);
      for (const v6 of [false, true]) {
        const addr = v6 ? '::1' : '127.0.0.1';
        const hex = v6 ? '00000000000000000000000000000001' : '7f000001';
        const family = v6 ? '6' : '4';
        const srv = createServer();
        const udp = createSocket(v6 ? 'udp6' : 'udp4');
        srv.listen(0, addr);
        await once(srv, 'listening');
        const remote = srv.address();
        if (!remote || typeof remote === 'string') throw new Error('address');
        const client = createConnection(remote.port, addr);
        try {
          await once(client, 'connect');
          udp.bind(0, v6 ? '::' : '0.0.0.0');
          await once(udp, 'listening');
          const tcp = 'tcp' + family + ' ' + hex + ' ' + client.localPort + ' ' + hex + ' ' + remote.port;
          expect(await owner.lookup(tcp)).toBe(true);
          expect(await unrelated.lookup(tcp)).toBe(false);
          expect(await owner.lookup(tcp, true)).toBe(false);
          expect(await unrelated.lookup(tcp, true)).toBe(true);
          expect(await unrelated.lookup(tcp.replace(/\d+$/, '1'), true)).toBe(false);
          expect(await owner.lookup(tcp + '\n')).toBe(false);
          expect(await owner.lookup(tcp.replace(/\d+$/, '1'))).toBe(false);
          expect(await owner.lookup('udp' + family + ' ' + hex + ' ' + udp.address().port + ' ' + hex + ' 443')).toBe(
            true,
          );
        } finally {
          client.destroy();
          srv.close();
          udp.close();
        }
      }
      expect(owner.closed).toBe(false);
    } finally {
      abort.abort();
      expect(owner.closed).toBe(true);
      owner.close();
    }
  },
  20000,
);
