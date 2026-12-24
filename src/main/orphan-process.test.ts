import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMAGE_OF_SCRIPT, isOurTpws, reapOrphan, reapOrphanImage } from './orphan-process';

const ours =
  '/Applications/F__K Blocks.app/Contents/Resources/macos/tpws --tlsrec=midsld --socks --bind-addr=127.0.0.1 --port=19876 --hostlist=/x/include-tls.txt';
let directory = '';
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = '';
});
async function pidFile(content: string) {
  directory = await mkdtemp(path.join(tmpdir(), 'orphan-'));
  const file = path.join(directory, 'tpws.pid');
  await writeFile(file, content);
  return file;
}
const exists = (file: string) =>
  readFile(file).then(
    () => true,
    () => false,
  );

describe('orphaned tpws', () => {
  it('recognises only tpws in SOCKS mode on our port', () => {
    expect(isOurTpws(ours, 19876)).toBe(true);
    expect(isOurTpws(ours, 19877)).toBe(false);
    expect(isOurTpws(ours, 1987)).toBe(false);
    expect(isOurTpws(ours.replace('--socks', '--socks-extra'), 19876)).toBe(false);
    expect(isOurTpws(ours.replace('--socks', ''), 19876)).toBe(false);
    expect(isOurTpws('/usr/bin/python3 tpws.py --socks --port=19876', 19876)).toBe(false);
    expect(isOurTpws('/bin/sh -c tpws-wrapper --socks --port=19876', 19876)).toBe(false);
  });

  it('ends a leftover tpws from the previous run and forgets the pid file', async () => {
    const file = await pidFile('4242\n');
    let alive = true;
    const commandOf = vi.fn(async () => (alive ? ours : null));
    const kill = vi.fn(() => {
      alive = false;
    });
    expect(await reapOrphan(file, 19876, commandOf, kill)).toBe(true);
    expect(kill).toHaveBeenCalledWith(4242, 'SIGTERM');
    expect(kill).not.toHaveBeenCalledWith(4242, 'SIGKILL');
    expect(await exists(file)).toBe(false);
  });

  it('uses SIGKILL when the leftover ignores SIGTERM', async () => {
    const file = await pidFile('4242');
    const kill = vi.fn();
    const commandOf = vi.fn(async () => ours);
    expect(await reapOrphan(file, 19876, commandOf, kill)).toBe(true);
    expect(commandOf.mock.calls.length).toBeLessThanOrEqual(8);
    expect(kill).toHaveBeenLastCalledWith(4242, 'SIGKILL');
  }, 10000);

  it('does not send SIGKILL if the pid was reused while waiting for tpws to exit', async () => {
    const file = await pidFile('4242');
    const kill = vi.fn();
    const commandOf = vi.fn(async () => ours.replace('midsld', 'host+1')).mockResolvedValueOnce(ours);
    expect(await reapOrphan(file, 19876, commandOf, kill)).toBe(true);
    expect(kill.mock.calls).toEqual([[4242, 'SIGTERM']]);
  });

  it('never touches a recycled pid that now belongs to another program', async () => {
    const file = await pidFile('4242');
    const kill = vi.fn();
    expect(await reapOrphan(file, 19876, async () => '/usr/bin/node server.js --port=19876', kill)).toBe(false);
    expect(kill).not.toHaveBeenCalled();
    expect(await exists(file)).toBe(false);
  });

  it('ignores a missing, stale or malformed pid file', async () => {
    const kill = vi.fn();
    directory = await mkdtemp(path.join(tmpdir(), 'orphan-'));
    expect(await reapOrphan(path.join(directory, 'none.pid'), 19876, async () => ours, kill)).toBe(false);
    for (const content of ['not a number', '1', '-5', `${process.pid}`, '99999999']) {
      const file = await pidFile(content);
      expect(await reapOrphan(file, 19876, async () => (content === '99999999' ? null : ours), kill)).toBe(false);
    }
    expect(kill).not.toHaveBeenCalled();
  });
});

describe('orphaned winws2', () => {
  const image = 'C:\\Program Files\\F__K Blocks\\resources\\zapret2\\winws2.exe';

  it('ends a leftover winws2 whose image is exactly ours and forgets the pid file', async () => {
    const file = await pidFile('4242\n');
    let alive = true;
    const imageOf = vi.fn(async () => (alive ? image.toUpperCase() : null)); // paths compare case-insensitively
    const kill = vi.fn(async () => {
      alive = false;
    });
    expect(await reapOrphanImage(file, image, imageOf, kill)).toBe(true);
    expect(kill).toHaveBeenCalledWith(4242);
    expect(await exists(file)).toBe(false);
  });

  it('preserves the pid for a retry if the same Windows engine survives taskkill', async () => {
    const file = await pidFile('4242');
    const kill = vi.fn(async () => {});
    await expect(reapOrphanImage(file, image, async () => image, kill)).rejects.toMatchObject({ code: 'FKB_ORPHAN' });
    expect(await exists(file)).toBe(true);
    const lookup = vi.fn(async () => 'C:/Windows/notepad.exe').mockResolvedValueOnce(image);
    expect(await reapOrphanImage(file, image, lookup, kill)).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(await exists(file)).toBe(false);
  });

  it('leaves a process with a reused pid and another image alone', async () => {
    const file = await pidFile('4242\n');
    const kill = vi.fn(async () => {});
    expect(await reapOrphanImage(file, image, async () => 'C:\\Windows\\notepad.exe', kill)).toBe(false);
    expect(await reapOrphanImage(file, image, async () => image, kill)).toBe(false); // pid file already consumed
    expect(kill).not.toHaveBeenCalled();
  });

  it('ignores a missing, garbage or tiny pid', async () => {
    const kill = vi.fn(async () => {});
    for (const text of ['', 'abc', '0', '4', '-7', '12; calc']) {
      const file = await pidFile(text);
      expect(await reapOrphanImage(file, image, async () => image, kill)).toBe(false);
    }
    expect(await reapOrphanImage('/nonexistent/winws2.pid', image, async () => image, kill)).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });
});

describe('image lookup on Windows', () => {
  it('prints the path as UTF-8, so a Cyrillic install folder still matches', () => {
    expect(IMAGE_OF_SCRIPT).toMatch(/OutputEncoding\s*=\s*\[System\.Text\.UTF8Encoding\]::new\(\$false\)/);
    expect(IMAGE_OF_SCRIPT).toContain('if (!$p.Path) { exit 1 }');
    expect(IMAGE_OF_SCRIPT).toMatch(/exit 0$/);
    expect(IMAGE_OF_SCRIPT.indexOf('OutputEncoding')).toBeLessThan(IMAGE_OF_SCRIPT.indexOf('$p.Path'));
  });

  it('ends an orphan that runs from a Cyrillic folder with different letter case', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'fkb-orphan-'));
    const pidFile = path.join(root, 'winws2.pid');
    await writeFile(pidFile, '4242\n');
    const kill = vi.fn(async () => undefined);
    let alive = true;
    const imageOf = async () => (alive ? 'C:\\Тест Блоки\\resources\\winws2.exe' : null);
    kill.mockImplementation(async () => {
      alive = false;
    });
    expect(await reapOrphanImage(pidFile, 'c:\\тест блоки\\Resources\\WINWS2.EXE', imageOf, kill)).toBe(true);
    expect(kill).toHaveBeenCalledWith(4242);
    await rm(root, { recursive: true, force: true });
  });
});
