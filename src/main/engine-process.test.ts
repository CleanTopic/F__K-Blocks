import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../engine/strategies', () => ({ buildStrategies: (_root: string, luaArgs: string[]) => [
  { id: 'mock-a', name: 'Mock A', args: [...luaArgs, '--mock=a'] },
  { id: 'mock-b', name: 'Mock B', args: [...luaArgs, '--mock=b'] },
] }));

import { createEngineProcessWith } from './engine-process';

class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  kill() { this.killed = true; return true; }
  spawn() { this.emit('spawn'); }
  exit(code: number | null = 0) { this.exitCode = code; this.emit('exit', code, null); }
}

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'engine fixture ')); roots.push(root);
  await writeFile(path.join(root, 'winws2.exe'), 'not executed');
  return root;
}
function harness(root: string) {
  const children: FakeChild[] = [];
  const spawn = vi.fn(() => { const child = new FakeChild(); children.push(child); return child as never; });
  return { engine: createEngineProcessWith(root, ['--lua-init=@fixture.lua'], spawn as never), children, spawn };
}

describe('engine process lifecycle', () => {
  it('starts only an allowlisted strategy with fixed executable/cwd and reports exit', async () => {
    const root = await fixture(); const { engine, children, spawn } = harness(root); const controller = new AbortController();
    const exited = vi.fn(); engine.onExit(exited);
    const pending = engine.start('mock-a', controller.signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce()); children[0].spawn(); await pending;
    expect(spawn).toHaveBeenCalledWith(path.join(root, 'winws2.exe'), ['--lua-init=@fixture.lua', '--mock=a'], expect.objectContaining({ cwd: root, shell: false, windowsHide: true }));
    expect(engine.isRunning()).toBe(true); children[0].exit(7); expect(exited).toHaveBeenCalledWith(7); expect(engine.isRunning()).toBe(false);
    await engine.dispose();
  });
  it('rejects unknown IDs and concurrent starts without spawning arbitrary commands', async () => {
    const root = await fixture(); const { engine, spawn } = harness(root); const controller = new AbortController();
    await expect(engine.start('C:\\arbitrary.exe', controller.signal)).rejects.toThrow('Неизвестная стратегия');
    expect(spawn).not.toHaveBeenCalled(); await engine.dispose();
  });
  it('cancels while spawn is pending and stops only its own child', async () => {
    const root = await fixture(); const { engine, children, spawn } = harness(root); const controller = new AbortController();
    const pending = engine.start('mock-a', controller.signal); await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    controller.abort(); expect(children[0].killed).toBe(true); children[0].exit(null);
    await expect(pending).rejects.toThrow('отменён'); expect(engine.isRunning()).toBe(false); await engine.dispose();
  });
  it('rejects an early child error, disposes idempotently and rejects later starts', async () => {
    const root = await fixture(); const { engine, children, spawn } = harness(root); const controller = new AbortController();
    const pending = engine.start('mock-b', controller.signal); await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    children[0].emit('error', new Error('fixture spawn failure'));
    await expect(pending).rejects.toThrow('Не удалось запустить');
    await engine.dispose(); await engine.dispose();
    await expect(engine.start('mock-a', new AbortController().signal)).rejects.toThrow('завершено');
  });
});
