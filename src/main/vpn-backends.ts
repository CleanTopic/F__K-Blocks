import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { resolveViaDoh, type DohFetch } from './doh-resolve';
import path from 'node:path';
import { serializeAwgConfig } from '../vpn/awg';
import { buildSingBoxConfig, serializeSingBoxConfig } from '../vpn/singbox-config';
import type { VpnBackend } from './vpn-manager';
import { probeTunnel, type ProbeProxy } from './vpn-probe';
import type { VpnEngineProcess } from './vpn-process';

export const SINGBOX_EXECUTABLE = process.platform === 'win32' ? 'sing-box.exe' : 'sing-box';
export const AWG_EXECUTABLE = 'amneziawg.exe';
/** Name of the AmneziaWG tunnel: the service becomes `AmneziaWGTunnel$fkb-vpn`. */
export const AWG_TUNNEL_NAME = 'fkb-vpn';
export const AWG_SERVICE_NAME = `AmneziaWGTunnel$${AWG_TUNNEL_NAME}`;

/** Only startup problems and the "started" marker are kept: the other lines name every destination visited. */
const SINGBOX_KEEP = /\b(WARN|ERROR|FATAL|PANIC)\b|sing-box started/i;
const SINGBOX_READY = /sing-box started/i;

/** File operations used by the backends; injectable so tests do not touch the disk. */
export interface VpnFiles {
  write(file: string, text: string): Promise<void>;
  remove(file: string): Promise<void>;
  exists(file: string): Promise<boolean>;
}

export const nodeVpnFiles: VpnFiles = {
  async write(file, text) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, { encoding: 'utf8', mode: 0o600 });
  },
  async remove(file) {
    await rm(file, { force: true });
  },
  async exists(file) {
    return access(file).then(
      () => true,
      () => false,
    );
  },
};

export interface SingBoxBackendOptions {
  /** Directory with sing-box.exe. */
  engineRoot: string;
  /** Directory for the generated config (userData/vpn/run); the file is removed after every run. */
  runDirectory: string;
  engine: VpnEngineProcess;
  files?: VpnFiles;
  routeCommand?: CommandRunner;
  /** A free local TCP port for the probe inbound. */
  pickPort?: () => Promise<number>;
  probe?: (proxy: ProbeProxy) => Promise<boolean>;
  /** DNS-over-HTTPS transport used when strict DNS closes the system resolver; injectable for tests. */
  dohFetch?: DohFetch;
}

export const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

/** VLESS through sing-box in TUN mode with per-program rules. */
export function createSingBoxBackend(options: SingBoxBackendOptions): VpnBackend {
  const files = options.files ?? nodeVpnFiles;
  const configFile = path.join(options.runDirectory, 'sing-box.json');
  const engine = options.engine;
  let proxy: ProbeProxy | null = null;
  let local = false;
  return {
    isInstalled: () => files.exists(path.join(options.engineRoot, SINGBOX_EXECUTABLE)),
    async start(profile, rules, signal) {
      if (profile.kind === 'awg') throw new Error('Этот профиль запускается другим движком.');
      // Resolve before installing TUN routes. Only pin the dial address for this run, preserving TLS SNI.
      if (rules.macos && rules.routingMode === 'selected') {
        // Sample both IPv4 halves. An idle utun or a private corporate route alone is harmless.
        const interfaces = await Promise.all(
          ['1.1.1.1', '208.67.222.222'].map(async (address) => {
            const result = await (options.routeCommand ?? runCommand)('/sbin/route', ['-n', 'get', address], 2000);
            return result.code === 0 && result.output.match(/interface:\s*(utun\d+)\b/)?.[1];
          }),
        );
        signal.throwIfAborted();
        if (interfaces[0] && interfaces[0] === interfaces[1])
          throw new Error(
            'Другой VPN уже направляет интернет через туннель. Отключите его перед запуском Sandbox, чтобы сохранить доступ к сети.',
          );
      }
      if (
        profile.kind === 'sandbox' &&
        (rules.macKillSwitch || !rules.macos || rules.routingMode !== 'selected' || rules.selectedApps.length)
      )
        throw new Error('Для этого режима требуется VLESS.');
      const vless = profile.kind === 'vless' ? profile.vless : null;
      // Strict DNS closes the system resolver, so the name goes over HTTPS to a fixed address instead.
      const host = !vless
        ? ''
        : isIP(vless.host)
          ? vless.host
          : rules.strictDns
            ? await resolveViaDoh(vless.host, options.dohFetch)
            : await lookup(vless.host, { order: 'ipv4first' }).then(
                ({ address }) => address,
                () => {
                  throw new Error('Не удалось определить адрес сервера VPN. Проверьте DNS или выберите другой сервер.');
                },
              );
      signal.throwIfAborted();
      proxy = vless
        ? {
            port: await (options.pickPort ?? freePort)(),
            username: randomBytes(8).toString('hex'),
            password: randomBytes(16).toString('hex'),
          }
        : null;
      const secrets =
        vless && proxy ? [vless.uuid, vless.publicKey ?? '', vless.shortId, proxy.username, proxy.password] : [];
      const config = buildSingBoxConfig(vless ? { ...vless, host } : null, rules, proxy ?? undefined);
      // Level "info" prints the "started" marker; everything but warnings is dropped by SINGBOX_KEEP.
      (config.log as Record<string, unknown>).level = 'info';
      await files.write(configFile, serializeSingBoxConfig(config));
      try {
        const check = await engine.runOnce(
          { executable: SINGBOX_EXECUTABLE, args: ['check', '-c', configFile], secrets },
          15_000,
        );
        if (check.code !== 0) {
          const reason = check.output[0] ? `: ${check.output[0]}` : '';
          throw new Error(`Конфигурация не прошла проверку движка${reason}`);
        }
        await engine.start(
          {
            executable: SINGBOX_EXECUTABLE,
            args: ['run', '-c', configFile, '--disable-color'],
            ...(vless && rules.macos && rules.macKillSwitch ? { macKillSwitch: { host, port: vless.port } } : {}),
            readyPattern: SINGBOX_READY,
            keepPattern: SINGBOX_KEEP,
            secrets,
          },
          signal,
        );
        local = !vless;
      } catch (error) {
        await files.remove(configFile).catch(() => undefined);
        throw error;
      }
    },
    async stop() {
      local = false;
      proxy = null;
      await engine.stop();
      await files.remove(configFile).catch(() => undefined);
    },
    isRunning: () => engine.isRunning(),
    killNow: () => engine.killNow?.(),
    probe: () =>
      local
        ? Promise.resolve(engine.isRunning())
        : proxy
          ? (options.probe ?? probeTunnel)(proxy)
          : Promise.resolve(false),
    onExit: (listener) => engine.onExit(() => listener()),
    getLog: () => engine.getLog(),
    async cleanup() {
      await files.remove(configFile);
    },
    dispose: () => engine.dispose(),
  };
}

/** Result of running a Windows command line tool: exit code and its first output line (already redacted). */
export type CommandRunner = (
  file: string,
  args: string[],
  timeoutMs: number,
  /** Added to the environment of the child (data for a fixed script goes here, never into the command line). */
  env?: Record<string, string>,
) => Promise<{ code: number | null; output: string }>;

export const runCommand: CommandRunner = (file, args, timeoutMs, env) =>
  new Promise((resolve) => {
    try {
      const options = {
        windowsHide: true,
        timeout: timeoutMs,
        shell: false,
        ...(env ? { env: { ...process.env, ...env } } : {}),
      };
      execFile(file, args, options, (error, stdout) => {
        const code = error
          ? typeof (error as { code?: unknown }).code === 'number'
            ? (error as { code: number }).code
            : 1
          : 0;
        resolve({ code, output: String(stdout ?? '').trim() });
      });
    } catch {
      resolve({ code: 1, output: '' });
    }
  });

export interface AwgBackendOptions {
  /** Directory with amneziawg.exe. */
  engineRoot: string;
  runDirectory: string;
  /** Absolute path of sc.exe (System32). */
  scPath: string;
  engine: VpnEngineProcess;
  files?: VpnFiles;
  run?: CommandRunner;
  /** How often a running tunnel is checked for having stopped. */
  pollMs?: number;
  waitUpMs?: number;
  probe?: () => Promise<boolean>;
}

/**
 * AmneziaWG through the tunnel service of the official amneziawg-windows client
 * (`amneziawg.exe /installtunnelservice <conf>`). There is no per-program routing: only AllowedIPs.
 */
export function createAwgBackend(options: AwgBackendOptions): VpnBackend {
  const files = options.files ?? nodeVpnFiles;
  const run = options.run ?? runCommand;
  const confFile = path.join(options.runDirectory, `${AWG_TUNNEL_NAME}.conf`);
  const pollMs = options.pollMs ?? 5000;
  const waitUp = options.waitUpMs ?? 15_000;
  const listeners = new Set<() => void>();
  let running = false;
  let timer: NodeJS.Timeout | undefined;
  const log: string[] = [];
  const note = (line: string) => {
    log.push(line);
    if (log.length > 100) log.shift();
  };

  const serviceRunning = async (): Promise<boolean> => {
    const result = await run(options.scPath, ['query', AWG_SERVICE_NAME], 5000);
    return result.code === 0 && /\bRUNNING\b/.test(result.output);
  };
  const uninstall = async (): Promise<void> => {
    const result = await options.engine.runOnce(
      { executable: AWG_EXECUTABLE, args: ['/uninstalltunnelservice', AWG_TUNNEL_NAME] },
      15_000,
    );
    if (result.code !== 0) note('Служба туннеля не найдена или уже удалена.');
  };
  const stopPolling = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };

  return {
    isInstalled: () => files.exists(path.join(options.engineRoot, AWG_EXECUTABLE)),
    async start(profile, _rules, signal) {
      if (profile.kind !== 'awg') throw new Error('Этот профиль запускается другим движком.');
      await uninstall().catch(() => undefined); // a leftover service of a crashed run
      await files.write(confFile, serializeAwgConfig(profile.awg));
      try {
        const installed = await options.engine.runOnce(
          { executable: AWG_EXECUTABLE, args: ['/installtunnelservice', confFile] },
          20_000,
        );
        if (installed.code !== 0) {
          note(installed.output.join(' ').slice(0, 300));
          throw new Error('Не удалось установить службу туннеля AmneziaWG. Нужны права администратора.');
        }
        const deadline = Date.now() + waitUp;
        for (;;) {
          if (signal.aborted) throw new Error('Запуск VPN отменён.');
          if (await serviceRunning()) break;
          if (Date.now() > deadline) throw new Error('Служба туннеля AmneziaWG не запустилась вовремя.');
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      } catch (error) {
        await uninstall().catch(() => undefined);
        await files.remove(confFile).catch(() => undefined);
        throw error;
      }
      running = true;
      note('Туннель AmneziaWG запущен.');
      timer = setInterval(() => {
        void serviceRunning().then((up) => {
          if (up || !running) return;
          running = false;
          stopPolling();
          note('Служба туннеля остановилась.');
          for (const listener of listeners) listener();
        });
      }, pollMs);
      timer.unref();
    },
    async stop() {
      running = false;
      stopPolling();
      await uninstall().catch(() => undefined);
      await files.remove(confFile).catch(() => undefined);
    },
    isRunning: () => running,
    probe: () => (options.probe ?? probeTunnel)(),
    onExit(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getLog: () => [...log],
    async cleanup() {
      if (!(await files.exists(path.join(options.engineRoot, AWG_EXECUTABLE)))) return;
      await uninstall();
      await files.remove(confFile);
    },
    async dispose() {
      stopPolling();
      listeners.clear();
      await options.engine.dispose();
    },
  };
}
