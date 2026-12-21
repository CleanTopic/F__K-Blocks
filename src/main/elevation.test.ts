import { describe, expect, it, vi } from 'vitest';
import { isElevatedGroupsOutput, isProcessElevated } from './elevation';

const high =
  '"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288","Mandatory group, Enabled by default, Enabled group"\n"BUILTIN\\Administrators","Alias","S-1-5-32-544","Group used for deny only"';
const medium =
  '"BUILTIN\\Administrators","Alias","S-1-5-32-544","Group used for deny only"\n"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192","Mandatory group"';

describe('elevation detection', () => {
  it('uses the integrity level, not mere Administrators membership', () => {
    expect(isElevatedGroupsOutput(high)).toBe(true);
    expect(isElevatedGroupsOutput('"x","Label","S-1-16-16384","y"')).toBe(true);
    expect(isElevatedGroupsOutput(medium)).toBe(false);
    expect(isElevatedGroupsOutput('S-1-16-122880')).toBe(false);
    expect(isElevatedGroupsOutput('')).toBe(false);
  });
  it('never probes outside Windows', async () => {
    const exec = vi.fn();
    await expect(isProcessElevated('linux', exec as never)).resolves.toBe(false);
    expect(exec).not.toHaveBeenCalled();
  });
  it('runs a fixed whoami without a shell and fails closed on errors', async () => {
    const ok = vi.fn((_f: string, _a: string[], _o: object, cb: (e: Error | null, out: string) => void) =>
      cb(null, high),
    );
    await expect(isProcessElevated('win32', ok as never)).resolves.toBe(true);
    expect(ok.mock.calls[0][0]).toMatch(/whoami\.exe$/i);
    expect(ok.mock.calls[0][1]).toEqual(['/groups', '/fo', 'csv', '/nh']);
    expect(ok.mock.calls[0][2]).not.toHaveProperty('shell');
    const fail = vi.fn((_f: string, _a: string[], _o: object, cb: (e: Error | null, out: string) => void) =>
      cb(new Error('x'), high),
    );
    await expect(isProcessElevated('win32', fail as never)).resolves.toBe(false);
    const thrown = vi.fn(() => {
      throw new Error('spawn');
    });
    await expect(isProcessElevated('win32', thrown as never)).resolves.toBe(false);
  });
  it('caches a positive answer but asks again after a negative one (a timeout must not stick)', async () => {
    vi.resetModules();
    const answers = [new Error('timeout'), null];
    const execFile = vi.fn((_f: string, _a: string[], _o: object, cb: (e: Error | null, out: string) => void) =>
      cb(answers.shift() ?? null, high),
    );
    vi.doMock('node:child_process', () => ({ execFile }));
    try {
      const fresh = await import('./elevation');
      await expect(fresh.isProcessElevated('win32')).resolves.toBe(false);
      await expect(fresh.isProcessElevated('win32')).resolves.toBe(true);
      await expect(fresh.isProcessElevated('win32')).resolves.toBe(true);
      expect(execFile).toHaveBeenCalledTimes(2);
    } finally {
      vi.doUnmock('node:child_process');
      vi.resetModules();
    }
  });
});
