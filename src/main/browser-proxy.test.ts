import { mkdtemp, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserProxy } from './browser-proxy';
let directory = '';
let live: BrowserProxy;
afterEach(async () => {
  await live?.stop();
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = '';
});
async function fixture(script: string) {
  directory = await mkdtemp(join(tmpdir(), 'browser-proxy-'));
  const executable = join(directory, 'helper');
  await writeFile(executable, '#!/bin/sh\n' + script + '\n', { mode: 0o700 });
  let signal!: () => void;
  const started = new Promise<void>((resolve) => {
    signal = resolve;
  });
  const proxy = new BrowserProxy(executable, directory, () => {
    if (proxy.state.phase !== 'starting') signal();
  });
  live = proxy;
  return Object.assign(proxy, { started });
}
describe.skipIf(process.platform === 'win32')('BrowserProxy', () => {
  it('starts on READY and releases the temporary settings on stdin EOF', async () => {
    const proxy = await fixture('echo READY; cat >/dev/null');
    const done = proxy.connect([]);
    await proxy.started;
    expect(proxy.state.phase).toBe('on');
    await Promise.all([proxy.stop(), proxy.stop(), done]);
    expect(proxy.state.phase).toBe('off');
    expect(await readdir(directory)).toEqual(['helper']);
  });
  it('keeps one helper per connection and releases its PAC endpoint on exit', async () => {
    const proxy = await fixture('echo "$1" >> urls; echo READY; cat >/dev/null');
    const done = proxy.connect([]);
    await proxy.started;
    expect(proxy.state.phase).toBe('on');
    await proxy.connect([]);
    const urls = (await readFile(join(directory, 'urls'), 'utf8')).trim().split('\n');
    expect(urls).toHaveLength(1);
    expect((await fetch(urls[0])).ok).toBe(true);
    await proxy.stop();
    await done;
    await expect(fetch(urls[0])).rejects.toThrow();
  });
  it('cleans up after authorization is declined', async () => {
    const proxy = await fixture('echo ERROR denied; exit 1');
    await proxy.connect([]);
    expect(proxy.state.phase).toBe('error');
    expect(proxy.state.detail).toContain('не разрешила');
    expect(await readdir(directory)).toEqual(['helper']);
  });
  it('serves a manual URL without invoking the network settings helper', async () => {
    const proxy = await fixture('echo unexpected > invoked; exit 1');
    const done = proxy.connect(['private.youtube.com'], true);
    await proxy.started;
    expect(proxy.state.pacUrl).toBeDefined();
    const url = proxy.state.pacUrl!;
    expect(await (await fetch(url)).text()).toContain('private.youtube.com');
    await proxy.stop();
    await done;
    expect(proxy.state.pacUrl).toBeUndefined();
    await expect(fetch(url)).rejects.toThrow();
    expect(await readdir(directory)).toEqual(['helper']);
  });
  it('explains why an interface-only setting was rolled back', async () => {
    const proxy = await fixture('echo ERROR scoped; exit 1');
    await proxy.connect([]);
    expect(proxy.state.phase).toBe('error');
    expect(proxy.state.detail).toContain('только к интерфейсу');
  });
  it('can cancel while preparing the PAC server', async () => {
    const proxy = await fixture('echo READY; cat >/dev/null');
    const done = proxy.connect([]);
    await proxy.stop();
    await done;
    expect(proxy.state.phase).toBe('off');
  });
  it('preserves restoration failures and closes the PAC server', async () => {
    const proxy = await fixture('echo READY; cat >/dev/null; echo ERROR restore; exit 1');
    const done = proxy.connect([]);
    await proxy.started;
    expect(proxy.state.phase).toBe('on');
    await proxy.stop();
    await done;
    expect(proxy.state.phase).toBe('error');
    expect(proxy.state.detail).toContain('восстановить');
  });
  it('reports an existing PAC without claiming to replace it', async () => {
    const proxy = await fixture('echo ERROR existing; exit 1');
    await proxy.connect([]);
    expect(proxy.state.detail).toContain('другой прокси');
  });
});
