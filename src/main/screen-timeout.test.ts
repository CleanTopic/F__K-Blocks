import { describe, expect, it } from 'vitest';
import type { ProbeResult } from '../shared/contracts';
import { screenTimeoutMs } from './screen-timeout';

const control = (latencyMs: number | null, ok = true): ProbeResult => ({
  serviceId: 'control',
  service: 'Контроль',
  decisive: false,
  target: 'www.google.com',
  protocol: 'HTTP/1.1',
  ok,
  latencyMs,
  detail: '',
});

describe('screenTimeoutMs', () => {
  it('keeps the regular timeout without control measurements', () => {
    expect(screenTimeoutMs([])).toBe(3000);
    expect(screenTimeoutMs([control(null, false)])).toBe(3000);
  });

  it('shortens the timeout on a fast network, but not below the minimum', () => {
    expect(screenTimeoutMs([control(300), control(280), control(900)])).toBe(1400);
    expect(screenTimeoutMs([control(50), control(60)])).toBe(1200);
    expect(screenTimeoutMs([control(50)])).toBe(1800);
    expect(screenTimeoutMs([control(50), control(700)])).toBe(2600);
  });

  it('keeps the regular timeout on a slow network and ignores other services', () => {
    expect(screenTimeoutMs([control(900), control(1200), control(1500)])).toBe(3000);
    expect(screenTimeoutMs([{ ...control(10), serviceId: 'discord' }])).toBe(3000);
  });
});
