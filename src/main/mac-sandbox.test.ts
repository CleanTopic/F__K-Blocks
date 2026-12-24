/** Opt-in test with a temporary Firefox profile. All listeners and destinations stay on loopback. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildSingBoxConfig } from '../vpn/singbox-config';
import { parseVlessLink } from '../vpn/vless';
import { freePort } from './vpn-backends';

const enabled = process.platform === 'darwin' && process.env.FKB_MAC_SANDBOX_SMOKE === '1';
const host = '127.0.0.1';
const bundle = '/Applications/Firefox.app';

it.runIf(enabled).each(['vless', 'direct', 'block', 'cisco-offline', 'cisco-gone'])(
  'routes real Firefox through the Mac %s rule',
  async (mode) => {
    const dir = await mkdtemp(join(tmpdir(), 'fkb-sandbox-'));
    const hits: string[] = [];
    const servers = ['direct', 'vless'].map((name) =>
      createServer((req, res) => {
        if (req.url === '/check') hits.push(name);
        res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Sandbox</title>');
      }),
    );
    const children: ReturnType<typeof spawn>[] = [];
    let logs = '';
    try {
      for (const server of servers) {
        server.listen(0, host);
        await once(server, 'listening');
      }
      const [target, relay] = servers.map((s) => (s.address() as AddressInfo).port);
      const port = await freePort(),
        proxy = await freePort(),
        uuid = randomUUID();
      const profile = parseVlessLink(`vless://${uuid}@${host}:${port}?security=none`);
      if (!profile.ok) throw Error(profile.message);
      const config = buildSingBoxConfig(profile.value, {
        macos: true,
        routingMode: mode === 'direct' ? 'all' : 'selected',
        selectedApps: mode === 'vless' ? [bundle] : [],
        bypassApps: mode === 'direct' ? [bundle] : [],
        blockedApps: mode === 'block' ? [bundle] : [],
        ciscoApps: mode.startsWith('cisco-') ? [bundle] : [],
        ...(mode === 'cisco-gone' ? { ciscoAdapter: 'utun999999', ciscoAddress: '192.0.2.1' } : {}),
      });
      const route = config.route as { rules: Record<string, unknown>[]; final: string; find_process: boolean };
      // Replace the privileged TUN with a private test proxy. The VLESS receiver forwards
      // to a distinct HTTP listener so the result measures actual delivery, not just logs.
      const file = join(dir, 'config.json');
      await writeFile(
        file,
        JSON.stringify({
          log: { level: 'debug', disabled: false },
          inbounds: [
            { type: 'mixed', tag: 'browser', listen: host, listen_port: proxy },
            { type: 'vless', tag: 'relay', listen: host, listen_port: port, users: [{ uuid }] },
          ],
          outbounds: config.outbounds,
          route: {
            find_process: route.find_process,
            final: route.final,
            rules: [
              { invert: true, ip_cidr: ['127.0.0.1/32'], port: target, action: 'reject' },
              { inbound: ['relay'], action: 'route', outbound: 'direct', override_port: relay },
              ...route.rules.filter((r) => r.process_path_regex),
            ],
          },
        }),
      );
      const engine = spawn('resources/vpn/sing-box/sing-box', ['run', '-c', file]);
      children.push(engine);
      for (const stream of [engine.stdout, engine.stderr])
        stream.on('data', (chunk) => {
          logs += chunk;
        });
      await vi.waitFor(() => expect(logs).toContain('sing-box started'), { timeout: 5000 });
      const prefs = {
        'network.proxy.type': 1,
        'network.proxy.http': host,
        'network.proxy.http_port': proxy,
        'network.proxy.share_proxy_settings': true,
        'network.proxy.no_proxies_on': '',
        'network.proxy.allow_hijacking_localhost': true,
        'network.proxy.failover_direct': false,
        'network.captive-portal-service.enabled': false,
        'network.connectivity-service.enabled': false,
        'browser.shell.checkDefaultBrowser': false,
      };
      await writeFile(
        join(dir, 'user.js'),
        Object.entries(prefs)
          .map(([k, v]) => 'user_pref(' + JSON.stringify(k) + ',' + JSON.stringify(v) + ');')
          .join('\n'),
      );
      const browser = spawn(
        bundle + '/Contents/MacOS/firefox',
        ['--headless', '--no-remote', '--profile', dir, `http://${host}:${target}/check`],
        { stdio: 'ignore' },
      );
      children.push(browser);
      await vi.waitFor(
        () => {
          expect(logs).toContain(bundle + '/Contents/');
          if (mode === 'block' || mode === 'cisco-offline')
            expect(logs).toMatch(/process_path_regex=.*Firefox.*=> reject/);
          else if (mode === 'cisco-gone')
            expect(logs).toMatch(
              /outbound\/direct\[cisco\].*(?:can't assign requested address|no such network interface)/i,
            );
          else expect(hits).toContain(mode);
        },
        { timeout: 12000 },
      );
      expect(hits.every((hit) => hit === mode)).toBe(true);
    } finally {
      for (const child of children.reverse()) {
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          const done = once(child, 'exit');
          child.kill();
          const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
          await done;
          clearTimeout(timer);
        }
      }
      servers.forEach((server) => {
        server.close();
        server.closeAllConnections();
      });
      await rm(dir, { recursive: true, force: true });
    }
  },
  30000,
);
