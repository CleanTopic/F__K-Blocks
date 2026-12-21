import { session } from 'electron';
import { MAC_PROXY_PORT } from '../engine/macos';
import { probeMacServices } from '../diagnostics/mac-probes';
import type { ProbeOptions } from '../diagnostics/probes';
import type { ServicePlan } from '../shared/service-plan';

let configured: Promise<Electron.Session> | undefined;

async function configure() {
  const ses = session.fromPartition('mac-diagnostics', { cache: false });
  await ses.setProxy({ mode: 'fixed_servers', proxyRules: `socks5://127.0.0.1:${MAC_PROXY_PORT}` });
  // Chromium can still resolve DIRECT immediately after setProxy on macOS.
  await ses.forceReloadProxyConfig();
  return ses;
}

/** The SOCKS endpoint stays fixed, but no socket may survive a change of strategy. */
export async function probeMac(signal: AbortSignal, plan: ServicePlan, _mode?: 'web' | 'full', options?: ProbeOptions) {
  signal.throwIfAborted();
  const reuse = !!configured;
  configured ??= configure().catch((error) => {
    configured = undefined;
    throw error;
  });
  const ses = await configured;
  if (reuse) await ses.closeAllConnections();
  signal.throwIfAborted();
  return probeMacServices(signal, plan, ses.fetch.bind(ses), options);
}
