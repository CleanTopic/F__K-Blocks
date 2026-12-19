import { describe, expect, it } from 'vitest';
import type { ProbeResult } from '../shared/contracts';
import { formatAttempt, formatRemaining } from './attempt-log';

const result = (overrides: Partial<ProbeResult>): ProbeResult => ({
  serviceId: 'discord',
  service: 'Discord',
  decisive: true,
  target: 'discord.com',
  protocol: 'HTTPS',
  ok: true,
  latencyMs: 300,
  elapsedMs: 300,
  detail: 'ok',
  ...overrides,
});

describe('formatAttempt', () => {
  it('puts arguments, engine start, each decisive request and the verdict into one line', () => {
    const line = formatAttempt({
      position: '2 из 160',
      name: 'multisplit, позиция 2',
      args: ['--lua-desync=multisplit:pos=2'],
      startMs: 210,
      ready: true,
      probeMs: 1500,
      results: [
        result({}),
        result({ target: 'www.youtube.com', ok: false, latencyMs: null, elapsedMs: 1500, detail: 'таймаут' }),
        result({ decisive: false, target: 'www.google.com' }),
      ],
      ok: false,
      totalMs: 1900,
    });
    expect(line).toBe(
      '[2 из 160] «multisplit, позиция 2» | аргументы: --lua-desync=multisplit:pos=2 | запуск 210 мс | discord.com HTTPS: ok 300 мс | www.youtube.com HTTPS: нет за 1500 мс — таймаут | пробы 1500 мс | итог: не подошла, всего 1900 мс',
    );
  });

  it('reports an engine that did not start and an unconfirmed readiness', () => {
    const line = formatAttempt({
      position: '1 из 3',
      name: 'x',
      args: [],
      startMs: 5000,
      ready: false,
      probeMs: null,
      results: [],
      error: 'Движок завершился до подтверждения запуска.',
      ok: false,
      totalMs: 5000,
    });
    expect(line).toContain('готовность не подтверждена');
    expect(line).toContain('ошибка: Движок завершился');
    expect(line).not.toContain('аргументы');
  });
});

describe('formatRemaining', () => {
  it('rounds to minutes and stays silent for the last two', () => {
    expect(formatRemaining(30_000)).toBe('');
    expect(formatRemaining(7 * 60_000)).toBe('около 7 мин');
    expect(formatRemaining((3 * 60 + 10) * 60_000)).toBe('около 3 ч 10 мин');
  });
});
