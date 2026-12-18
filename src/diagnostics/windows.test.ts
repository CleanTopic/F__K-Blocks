import { describe, expect, it, vi } from 'vitest';
import { inspectWindows } from './windows';

describe('read-only Windows checks', () => {
  it('distinguishes running and stopped BFE', async () => {
    const previous = process.env.SystemRoot;
    process.env.SystemRoot = 'C:\\Windows';
    try {
      expect((await inspectWindows('win32', async () => 'STATE : 4 RUNNING'))[0].state).toBe('ok');
      expect((await inspectWindows('win32', async () => 'STATE : 1 STOPPED'))[0].state).toBe('warning');
      expect((await inspectWindows('win32', async () => 'unexpected output'))[0].state).toBe('unknown');
      expect(
        (
          await inspectWindows('win32', async () => {
            throw new Error('timeout');
          })
        )[0].state,
      ).toBe('unknown');
    } finally {
      if (previous === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = previous;
    }
  });

  it('does not execute Windows commands on other platforms', async () => {
    const command = vi.fn(async () => '');
    expect((await inspectWindows('linux', command))[0].state).toBe('skipped');
    expect(command).not.toHaveBeenCalled();
  });

  it('distinguishes proxy enabled, disabled and unavailable', async () => {
    const previous = process.env.SystemRoot;
    process.env.SystemRoot = 'C:\\Windows';
    try {
      const command = async (_file: string, args: string[]) =>
        args[0] === 'query' && args[1] === 'BFE' ? 'STATE : 4 RUNNING' : 'ProxyEnable REG_DWORD 0x1';
      expect((await inspectWindows('win32', command))[1].state).toBe('warning');
      expect(
        (
          await inspectWindows('win32', async (_file, args) =>
            args[1] === 'BFE' ? 'STATE : 4' : 'ProxyEnable REG_DWORD 0x0',
          )
        )[1].state,
      ).toBe('ok');
      expect(
        (
          await inspectWindows('win32', async () => {
            throw new Error('failed');
          })
        )[1].state,
      ).toBe('unknown');
    } finally {
      if (previous === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = previous;
    }
  });
});
