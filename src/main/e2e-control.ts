import { createServer, type IncomingMessage, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { InspectionReport, InstalledApp, SettingsUpdateResult, VpnState, ZapretState } from '../shared/contracts';
import type { ServicePlan } from '../shared/service-plan';
import type { EngineProcess } from './engine-process';
import type { VpnManager } from './vpn-manager';
import type { ZapretOrchestrator } from './orchestrator';
import { buildStrategies } from '../engine/strategies';

import { e2eRequested } from './e2e-gate';

export interface E2eContext {
  userData: string;
  isPackaged: boolean;
  orchestrator(): ZapretOrchestrator | null;
  vpn(): VpnManager | null;
  engine(): EngineProcess | null;
  loadPlan(): Promise<ServicePlan>;
  inspect(): Promise<InspectionReport>;
  hostlists(): import('../engine/hostlists').HostlistFiles;
  appLog(): string;
  /** 'pending' until the window is ready, 'window' until the launch update check is done, then 'done'. */
  startup(): string;
  updateSettings(input: unknown): Promise<SettingsUpdateResult>;
  /** The installed-programs scan the Sandbox picker uses (a PowerShell script on Windows). */
  scanApps(): Promise<InstalledApp[]>;
  quit(): void;
}

type Params = Record<string, unknown>;

const VPN_METHODS = [
  'getState',
  'setExperimental',
  'importProfile',
  'selectProfile',
  'removeProfile',
  'addApp',
  'removeApp',
  'setKillSwitch',
  'setStrictDns',
  'setRoutingMode',
  'connect',
  'disconnect',
] as const;

function bodyOf(request: IncomingMessage): Promise<Params> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('too large'));
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Params) : {});
      } catch (error) {
        reject(error as Error);
      }
    });
    request.on('error', reject);
  });
}

const sameToken = (given: string | undefined, expected: string): boolean => {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

export function createE2eHandler(context: E2eContext) {
  const need = <T>(value: T | null, name: string): T => {
    if (!value) throw new Error(`${name} is not ready`);
    return value;
  };
  return async (method: string, params: Params): Promise<unknown> => {
    switch (method) {
      case 'ping':
        return { pong: true };
      case 'info':
        return {
          pid: process.pid,
          execPath: process.execPath,
          userData: context.userData,
          isPackaged: context.isPackaged,
          startup: context.startup(),
          version: process.versions.electron,
        };
      case 'zapret.initialize':
        return need(context.orchestrator(), 'orchestrator').initialize();
      case 'zapret.state': {
        const state: ZapretState = need(context.orchestrator(), 'orchestrator').getState();
        return { ...state, report: undefined };
      }
      case 'zapret.setEnabled':
        return need(context.orchestrator(), 'orchestrator').setEnabled(params.enabled === true);
      case 'zapret.updateSettings':
        return context.updateSettings(params.settings);
      case 'zapret.restart':
        return need(context.orchestrator(), 'orchestrator').restart();
      case 'zapret.strategies': {
        const report = await context.inspect();
        await context.loadPlan();
        const root = report.installation.root;
        if (!root) throw new Error('no bundled engine root');
        const list = buildStrategies(root, report.luaInitArgs, context.hostlists());
        return {
          root,
          luaInit: report.luaInitArgs.length,
          strategies: list.map(({ id, name, args }) => ({ id, name, args })),
        };
      }
      case 'zapret.runStrategy': {
        const engine = need(context.engine(), 'engine');
        await context.loadPlan();
        await engine.start(String(params.id), new AbortController().signal);
        return { running: engine.isRunning(), ready: engine.readyConfirmed?.() ?? null };
      }
      case 'zapret.stopStrategy':
        await need(context.engine(), 'engine').stop();
        return { running: need(context.engine(), 'engine').isRunning() };
      case 'zapret.engineLog':
        return need(context.engine(), 'engine').getLog();
      case 'apps.scan': {
        const apps = await context.scanApps();
        return { count: apps.length, sample: apps.slice(0, 5).map((item) => item.path) };
      }
      case 'app.log':
        return context.appLog();
      case 'quit':
        setTimeout(() => context.quit(), 50);
        return { quitting: true };
      default: {
        if (method.startsWith('vpn.')) {
          const name = method.slice(4);
          if (!(VPN_METHODS as readonly string[]).includes(name)) throw new Error('unknown vpn method');
          const vpn = need(context.vpn(), 'vpn') as unknown as Record<
            string,
            (...args: unknown[]) => Promise<VpnState>
          >;
          const args = Array.isArray(params.args) ? (params.args as unknown[]) : [];
          return vpn[name](...args);
        }
        throw new Error(`unknown method ${method}`);
      }
    }
  };
}

/** Starts the control server; resolves with it once it listens. */
export function startE2eControl(context: E2eContext, env: NodeJS.ProcessEnv = process.env): Promise<Server> {
  if (!e2eRequested(env)) return Promise.reject(new Error('e2e control is not enabled'));
  const token = env.FKB_E2E_TOKEN as string;
  const handle = createE2eHandler(context);
  const server = createServer((request, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'POST' || !sameToken(request.headers['x-fkb-e2e'] as string | undefined, token))
      return reply(403, { error: 'forbidden' });
    bodyOf(request)
      .then(async (params) => {
        const { method, ...rest } = params as { method?: unknown } & Params;
        if (typeof method !== 'string') throw new Error('method is required');
        reply(200, { result: (await handle(method, rest)) ?? null });
      })
      .catch((error: unknown) => reply(500, { error: error instanceof Error ? error.message : String(error) }));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(env.FKB_E2E_PORT), '127.0.0.1', () => resolve(server));
  });
}
