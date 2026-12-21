// Read-only network diagnostic for YouTube media delivery on macOS.
// Measures TCP/TLS to each host directly and through a private tpws (every Mac profile) and prints the
// interface the OS routes each address through. Changes no system setting: tpws listens on a test port.
//   npm run diag:tls
//   FKB_MEDIA_HOSTS=rr1---sn-xxxx.googlevideo.com,rr2---sn-yyyy.googlevideo.com npm run diag:tls
// Take media host names from `Media host` lines printed by `npm run smoke:video:chromium`.
const { spawn, execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const dns = require('node:dns').promises;

const PORT = Number(process.env.FKB_PROXY_PORT || 19878);
const TIMEOUT = 6000;
// Keep in sync with macStrategies() in src/engine/macos.ts.
const PROFILES = [
  ['mac-tlsrec-midsld', '--tlsrec=midsld'],
  ['mac-tlsrec-1', '--tlsrec=host+1'],
  ['mac-tlsrec-3', '--tlsrec=host+3'],
  ['mac-tlsrec-5', '--tlsrec=host+5'],
];
const HOSTLIST = [
  'youtube.com',
  'youtu.be',
  'ytimg.com',
  'googlevideo.com',
  'yt3.ggpht.com',
  'youtubei.googleapis.com',
];
const hosts = (process.env.FKB_MEDIA_HOSTS || '')
  .split(',')
  .filter(Boolean)
  .map((h) => {
    if (!/^[a-z0-9.-]+$/i.test(h)) throw new Error('Invalid host in FKB_MEDIA_HOSTS');
    return h;
  });
const targets = ['www.youtube.com', 'i.ytimg.com', 'redirector.googlevideo.com', ...hosts];

function routeInterface(ip) {
  try {
    const out = execFileSync('route', ['-n', 'get', ip], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return /interface:\s*(\S+)/.exec(out)?.[1] ?? '?';
  } catch {
    return '?';
  }
}

function socks5(host) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(PORT, '127.0.0.1');
    socket.setTimeout(TIMEOUT, () => {
      socket.destroy();
      reject(new Error('socks timeout'));
    });
    socket.once('error', reject);
    socket.once('close', () => reject(new Error('SOCKS connection closed')));
    let stage = 0;
    socket.on('connect', () => socket.write(Buffer.from([5, 1, 0])));
    socket.on('data', (data) => {
      if (stage === 0) {
        stage = 1;
        const name = Buffer.from(host);
        socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([1, 0xbb])]));
      } else {
        socket.removeAllListeners('data');
        socket.setTimeout(0);
        if (data[1] === 0) resolve(socket);
        else {
          socket.destroy();
          reject(new Error('socks reply ' + data[1]));
        }
      }
    });
  });
}

async function handshake(host, via, ip) {
  const started = Date.now();
  let socket;
  try {
    if (via === 'socks') socket = await socks5(host);
    else
      socket = await new Promise((resolve, reject) => {
        const s = net.connect({ host: ip, port: 443 });
        s.setTimeout(TIMEOUT, () => {
          s.destroy();
          reject(new Error('tcp timeout'));
        });
        s.once('error', reject);
        s.once('connect', () => {
          s.setTimeout(0);
          resolve(s);
        });
      });
    const tcp = Date.now() - started;
    return await new Promise((resolve) => {
      const secure = tls.connect({ socket, servername: host, ALPNProtocols: ['h2', 'http/1.1'] });
      secure.setTimeout(TIMEOUT, () => {
        secure.destroy();
        resolve(`TLS timeout (tcp ${tcp} ms)`);
      });
      secure.once('error', (e) => resolve(`TLS error ${e.code || e.message}`));
      secure.once('secureConnect', () => {
        resolve(`ok ${Date.now() - started} ms ${secure.alpnProtocol}`);
        secure.destroy();
      });
    });
  } catch (e) {
    socket?.destroy();
    return e.message;
  }
}

async function main() {
  if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw new Error('Invalid FKB_PROXY_PORT');
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => server.close((error) => (error ? reject(error) : resolve())));
  });
  const rows = [];
  const resolved = new Map();
  for (const host of targets) {
    const [v4, v6] = await Promise.all([dns.resolve4(host).catch(() => []), dns.resolve6(host).catch(() => [])]);
    const ip = v4[0];
    resolved.set(host, ip);
    console.log(
      `${host}  A=${v4.slice(0, 2).join(',') || '-'} AAAA=${v6.length ? 'yes' : 'no'} route=${ip ? routeInterface(ip) : '-'}`,
    );
    if (ip) rows.push([host, 'direct', await handshake(host, 'direct', ip)]);
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'fkb-diag-'));
  try {
    const list = path.join(dir, 'hosts.txt');
    writeFileSync(list, HOSTLIST.join('\n') + '\n');
    for (const [id, arg] of PROFILES) {
      const child = spawn(
        path.resolve(__dirname, '../resources/macos/tpws'),
        ['--socks', '--bind-addr=127.0.0.1', `--port=${PORT}`, `--hostlist=${list}`, arg],
        { stdio: 'ignore' },
      );
      // Register before the startup delay: a failed bind can close tpws immediately.
      const closed = new Promise((resolve) => child.once('close', resolve));
      let failure;
      child.once('error', (error) => {
        failure = error;
      });
      const checkRunning = () => {
        if (failure) throw failure;
        if (child.exitCode !== null || child.signalCode !== null)
          throw new Error(`tpws exited during ${id}: ${child.exitCode ?? child.signalCode}`);
      };
      try {
        await new Promise((resolve) => setTimeout(resolve, 800));
        checkRunning();
        for (const host of targets) {
          rows.push([host, id, await handshake(host, 'socks')]);
          checkRunning();
        }
      } finally {
        if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
        const force = setTimeout(() => child.kill('SIGKILL'), 2000);
        await closed;
        clearTimeout(force);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log('');
  for (const [host, via, result] of rows) console.log(host.padEnd(46), via.padEnd(18), result);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
