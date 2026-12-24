import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVpnEngineProcess, VPN_NOT_ELEVATED_MESSAGE } from './vpn-process';

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  kill() {
    this.killed = true;
    // A real process exits shortly after being killed.
    queueMicrotask(() => this.exit(null));
    return true;
  }
  spawn() {
    this.emit('spawn');
  }
  exit(code: number | null = 0) {
    this.exitCode = code ?? 1;
    this.emit('exit', code, null);
  }
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(file = 'sing-box.exe') {
  const created = await mkdtemp(path.join(os.tmpdir(), 'vpn engine '));
  roots.push(created);
  const root = await realpath(created);
  await writeFile(path.join(root, file), 'not executed');
  return root;
}

function harness(root: string, options: Parameters<typeof createVpnEngineProcess>[1] = {}) {
  const children: FakeChild[] = [];
  const spawn = vi.fn(() => {
    const child = new FakeChild();
    children.push(child);
    return child;
  });
  const engine = createVpnEngineProcess(root, options, spawn as never);
  return { engine, spawn, children };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
/** Waits until the engine under test has spawned its (fake) child; the lookups before that are asynchronous. */
const spawned = async (children: unknown[]) => {
  for (let i = 0; i < 200 && children.length === 0; i++) await tick();
};

describe('createVpnEngineProcess integrity', () => {
  it('does not spawn when verification fails', async () => {
    const root = await fixture();
    const verify = vi.fn().mockRejectedValue(new Error('integrity'));
    const { engine, spawn } = harness(root, { verify });
    await expect(engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal)).rejects.toThrow(
      'integrity',
    );
    await expect(engine.runOnce({ executable: 'sing-box.exe', args: [] }, 1000)).rejects.toThrow('integrity');
    expect(verify).toHaveBeenCalledWith(root, 'sing-box.exe');
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('createVpnEngineProcess', () => {
  it('rejects a relative engine directory', () => {
    expect(() => createVpnEngineProcess('engines')).toThrow();
  });

  it('spawns without a shell, from the engine directory, with a minimal environment', async () => {
    const root = await fixture();
    const { engine, spawn, children } = harness(root);
    const started = engine.start(
      { executable: 'sing-box.exe', args: ['run', '-c', 'x.json'] },
      new AbortController().signal,
    );
    await spawned(children);
    children[0].spawn();
    await started;
    const [exe, args, options] = spawn.mock.calls[0] as unknown as [string, string[], Record<string, unknown>];
    expect(exe).toBe(path.join(root, 'sing-box.exe'));
    expect(args).toEqual(['run', '-c', 'x.json']);
    expect(options).toMatchObject({ shell: false, cwd: root, windowsHide: true });
    expect(
      Object.keys(options.env as object).every((key) => ['SystemRoot', 'windir', 'TEMP', 'TMP', 'PATH'].includes(key)),
    ).toBe(true);
    expect(engine.isRunning()).toBe(true);
    await engine.stop();
    expect(children[0].killed).toBe(true);
    expect(engine.isRunning()).toBe(false);
  });

  it('fails with a clear message when the engine is not installed', async () => {
    const root = await fixture('other.exe');
    const { engine, spawn } = harness(root);
    await expect(engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal)).rejects.toThrow(
      'Движок VPN не установлен.',
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses names that are not plain file names and symlinks that leave the directory', async () => {
    const root = await fixture();
    const { engine, spawn } = harness(root);
    for (const name of ['..\\evil.exe', '../x', 'a b.exe', 'sub/sing-box.exe', '']) {
      await expect(engine.start({ executable: name, args: [] }, new AbortController().signal)).rejects.toThrow();
    }
    const outside = await fixture('real.exe');
    await symlink(path.join(outside, 'real.exe'), path.join(root, 'link.exe')).catch(() => undefined);
    await expect(engine.start({ executable: 'link.exe', args: [] }, new AbortController().signal)).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('fails closed when the app is not elevated', async () => {
    const root = await fixture();
    const { engine, spawn } = harness(root, { ensureElevated: async () => false });
    await expect(engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal)).rejects.toThrow(
      VPN_NOT_ELEVATED_MESSAGE,
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('waits for the ready marker and keeps only wanted, redacted lines', async () => {
    const root = await fixture();
    const { engine, children } = harness(root);
    const started = engine.start(
      {
        executable: 'sing-box.exe',
        args: [],
        readyPattern: /sing-box started/,
        keepPattern: /WARN|started/,
        secrets: ['s3cr3t-uuid'],
      },
      new AbortController().signal,
    );
    await spawned(children);
    const child = children[0];
    child.spawn();
    child.stderr.write('INFO inbound connection to private.example.com:443\n');
    child.stderr.write('WARN bad thing with s3cr3t-uuid inside\n');
    let settled = false;
    void started.then(() => (settled = true));
    await tick();
    expect(settled).toBe(false);
    child.stderr.write('INFO sing-box started (0.3s)\n');
    await started;
    const log = engine.getLog().join('\n');
    expect(log).toContain('WARN bad thing with *** inside');
    expect(log).toContain('sing-box started');
    expect(log).not.toContain('private.example.com');
    expect(log).not.toContain('s3cr3t-uuid');
  });

  it('counts an engine that stays alive after the ready timeout as started, and an exit before it as failure', async () => {
    const root = await fixture();
    const alive = harness(root, { readyTimeoutMs: 20 });
    const first = alive.engine.start(
      { executable: 'sing-box.exe', args: [], readyPattern: /never/ },
      new AbortController().signal,
    );
    await spawned(alive.children);
    alive.children[0].spawn();
    await expect(first).resolves.toBeUndefined();
    await alive.engine.stop();

    const dying = harness(root, { readyTimeoutMs: 1000 });
    const second = dying.engine.start(
      { executable: 'sing-box.exe', args: [], readyPattern: /never/ },
      new AbortController().signal,
    );
    await spawned(dying.children);
    dying.children[0].spawn();
    dying.children[0].exit(1);
    await expect(second).rejects.toThrow('завершился до подтверждения');
  });

  it('notifies exit listeners when the engine dies by itself', async () => {
    const root = await fixture();
    const { engine, children } = harness(root);
    const exits: Array<number | null> = [];
    engine.onExit((code) => exits.push(code));
    const started = engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal);
    await spawned(children);
    children[0].spawn();
    await started;
    children[0].exit(3);
    expect(exits).toEqual([3]);
    expect(engine.isRunning()).toBe(false);
  });

  it('retains a live tunnel after failed kills and permits another stop, never another start', async () => {
    const forceKill = vi.fn(async () => {});
    const { engine, children } = harness(await fixture(), { forceKill, stopTimeoutMs: 10 });
    const spec = { executable: 'sing-box.exe', args: [] };
    const signal = new AbortController().signal;
    const start = engine.start(spec, signal);
    await spawned(children);
    const child = children[0];
    Object.assign(child, { pid: 4242 });
    child.spawn();
    await start;
    child.kill = () => {
      child.emit('error', new Error('kill EPERM'));
      return false;
    };
    await expect(engine.stop()).rejects.toThrow('Не удалось остановить');
    expect(forceKill).toHaveBeenCalledWith(4242);
    expect(engine.isRunning()).toBe(true);
    await expect(engine.start(spec, signal)).rejects.toThrow('уже запущен');
    forceKill.mockImplementation(async () => child.exit());
    await engine.stop();
    expect(engine.isRunning()).toBe(false);
  });

  it('does not spawn after a cancellation during orphan cleanup', async () => {
    const controller = new AbortController();
    const { engine, spawn } = harness(await fixture(), {
      pidFile: 'ignored',
      reapOrphan: async () => {
        controller.abort();
        return true;
      },
    });
    await expect(engine.start({ executable: 'sing-box.exe', args: [] }, controller.signal)).rejects.toThrow('отменён');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('killNow kills the child and its tree at once, without waiting for an orderly stop', async () => {
    const root = await fixture();
    const forceKill = vi.fn(async () => undefined);
    const { engine, children } = harness(root, { forceKill });
    expect(() => engine.killNow?.()).not.toThrow();
    const started = engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal);
    await spawned(children);
    Object.assign(children[0], { pid: 4321 });
    children[0].spawn();
    await started;
    engine.killNow?.();
    expect(children[0].killed).toBe(true);
    expect(forceKill).toHaveBeenCalledWith(4321);
  });

  it('cancels a start in progress through the abort signal and refuses a second child', async () => {
    const root = await fixture();
    const { engine, children } = harness(root);
    const controller = new AbortController();
    const started = engine.start({ executable: 'sing-box.exe', args: [], readyPattern: /never/ }, controller.signal);
    await spawned(children);
    children[0].spawn();
    await expect(engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal)).rejects.toThrow(
      'уже запущен',
    );
    controller.abort();
    await expect(started).rejects.toThrow('отменён');
    expect(children[0].killed).toBe(true);
  });

  it('runOnce returns the exit code and redacted output', async () => {
    const root = await fixture();
    const { engine, children } = harness(root);
    const pending = engine.runOnce({ executable: 'sing-box.exe', args: ['check'], secrets: ['topsecret1'] }, 1000);
    await spawned(children);
    children[0].stderr.write('FATAL decode config: topsecret1 bad\n');
    await tick();
    children[0].exit(1);
    await expect(pending).resolves.toEqual({ code: 1, output: ['FATAL decode config: *** bad'] });
  });

  it('dispose stops the child and rejects later starts', async () => {
    const root = await fixture();
    await mkdir(path.join(root, 'sub'));
    const { engine, children } = harness(root);
    const started = engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal);
    await spawned(children);
    children[0].spawn();
    await started;
    await engine.dispose();
    expect(children[0].killed).toBe(true);
    await expect(
      engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal),
    ).rejects.toThrow();
  });
});

describe('createVpnEngineProcess orphans', () => {
  it('ends an engine left by a crashed app before starting, records its own pid and forgets it on exit', async () => {
    const root = await fixture();
    const pidFile = path.join(root, 'sing-box.pid');
    const reapOrphan = vi.fn().mockResolvedValue(true);
    const { engine, children } = harness(root, { pidFile, reapOrphan });
    const started = engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal);
    await spawned(children);
    children[0].spawn();
    await started;
    expect(reapOrphan).toHaveBeenCalledWith(pidFile, path.join(root, 'sing-box.exe'));
    await engine.stop();
  });

  it('does nothing about orphans without a pid file', async () => {
    const root = await fixture();
    const reapOrphan = vi.fn();
    const { engine, children } = harness(root, { reapOrphan });
    const started = engine.start({ executable: 'sing-box.exe', args: [] }, new AbortController().signal);
    await spawned(children);
    children[0].spawn();
    await started;
    expect(reapOrphan).not.toHaveBeenCalled();
    await engine.stop();
  });
});
