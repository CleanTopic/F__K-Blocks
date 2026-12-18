import { it, expect } from 'vitest';
import path from 'node:path';
import { inspectBundledInstallation } from '../engine/index';
import { runDiagnostics } from './index';
it('inspects actual bundled resources without executing them', async () => {
  const installation = await inspectBundledInstallation(path.resolve('resources'));
  const report = await runDiagnostics(installation);
  const required = report.checks.filter(
    (c) =>
      c.id === 'installation' ||
      c.id === 'winws2' ||
      c.id.startsWith('dependency-') ||
      c.id.startsWith('lua-required-') ||
      c.id === 'lua-init',
  );
  console.log(
    JSON.stringify({
      status: report.status,
      required: required.map((c) => ({ id: c.id, status: c.status })),
      luaCount: installation.luaFiles.length,
      luaInitArgs: report.luaInitArgs,
      windows: report.checks.filter((c) => c.id.startsWith('windows-')),
      network: report.checks.find((c) => c.id === 'network')?.status,
    }),
  );
  expect(required).toHaveLength(12);
  expect(required.every((c) => c.status === 'passed')).toBe(true);
  expect(report.luaInitArgs).toHaveLength(2);
  expect(report.luaInitArgs.every((arg) => path.isAbsolute(arg.slice('--lua-init=@'.length)))).toBe(true);
}, 15000);
