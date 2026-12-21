import type { VpnTiming } from './vpn-manager';

/**
 * Gate of the Windows end-to-end test entry point (src/main/e2e-control.ts, .github/workflows/windows-e2e.yml). The entry point exists only in a build made
 * with FKB_E2E_BUILD=1 (the bundler replaces `__FKB_E2E__` with `false` everywhere else and drops this module), and
 * even then it needs FKB_E2E_PORT and FKB_E2E_TOKEN in the environment. It listens on 127.0.0.1 only, every request
 * must carry the token, and it offers a fixed list of methods that call the same objects the IPC handlers use.
 */
export const e2eBuild = (): boolean => typeof __FKB_E2E__ !== 'undefined' && __FKB_E2E__;

export const e2eRequested = (env: NodeJS.ProcessEnv = process.env): boolean =>
  e2eBuild() && !!env.FKB_E2E_PORT && !!env.FKB_E2E_TOKEN;

/** Faster watchdog for the run: FKB_E2E_VPN_TIMING='{"probeIntervalMs":3000,"probeFailures":2,"backoffMs":[1000,2000]}'. */
export function e2eVpnTiming(env: NodeJS.ProcessEnv = process.env): VpnTiming | undefined {
  if (!e2eRequested(env) || !env.FKB_E2E_VPN_TIMING) return undefined;
  const value = JSON.parse(env.FKB_E2E_VPN_TIMING) as Partial<VpnTiming>;
  if (
    !Number.isFinite(value.probeIntervalMs) ||
    !Number.isFinite(value.probeFailures) ||
    !Array.isArray(value.backoffMs) ||
    !value.backoffMs.length
  )
    throw new Error('FKB_E2E_VPN_TIMING is invalid');
  return value as VpnTiming;
}
