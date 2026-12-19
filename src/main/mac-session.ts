import { session } from 'electron';
import { MAC_PROXY_PORT } from '../engine/macos';
import { probeMacServices } from '../diagnostics/mac-probes';
import type { ServicePlan } from '../shared/service-plan';

/** Only the availability check is internal. Browsing stays in the user's browser. */
export async function probeMac(signal: AbortSignal, plan: ServicePlan) {
  const ses = session.fromPartition('mac-diagnostics', { cache: false });
  await ses.setProxy({ mode: 'fixed_servers', proxyRules: `socks5://127.0.0.1:${MAC_PROXY_PORT}` });
  await ses.closeAllConnections();
  return probeMacServices(signal, plan, ses.fetch.bind(ses));
}
