import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawn as spawnChild } from 'node:child_process';
import { createServer } from 'node:net';
import { PassThrough } from 'node:stream';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../engine/strategies', () => ({
  buildStrategies: (_root: string, luaArgs: string[]) => [
    { id: 'mock-a', name: 'Mock A', args: [...luaArgs, '--mock=a'] },
    { id: 'mock-b', name: 'Mock B', args: [...luaArgs, '--mock=b'] },
  ],
  buildGeneratedStrategy: (
    _root: string,
    luaArgs: string[],
    _hostlists: unknown,
    generated: { id: string; name: string; args: string[] },
  ) => {
    if (generated.args.includes('--rejected')) throw new TypeError('not allowed');
    return { id: generated.id, name: generated.name, args: [...luaArgs, ...generated.args] };
  },
}));

import { createEngineProcessWith, NOT_ELEVATED_MESSAGE } from './engine-process';

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  ignoreKill = false;
  signals: Array<NodeJS.Signals | undefined> = [];
  pid = 4242;
  kill(signal?: NodeJS.Signals) {
    this.killed = true;
    this.signals.push(signal);
    if (this.ignoreKill && signal !== 'SIGKILL') return true;
    if (this.ignoreKill) queueMicrotask(() => this.exit(137));
    return true;
  }
  spawn() {
    this.emit('spawn');
  }
  exit(code: number | null = 0) {
    this.exitCode = code;
    this.emit('exit', code, null);
  }
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const created = await mkdtemp(path.join(os.tmpdir(), 'engine fixture '));
  roots.push(created);
  const root = await realpath(created); // engine canonicalizes; tmpdir may be a symlink (macOS)
  await writeFile(path.join(root, 'winws2.exe'), 'not executed');
  return root;
}
function harness(root: string, options: Parameters<typeof createEngineProcessWith>[3] = {}) {
  const children: FakeChild[] = [];
  const spawn = vi.fn(() => {
    const child = new FakeChild();
    children.push(child);
    return child as never;
  });
  return {
    engine: createEngineProcessWith(root, ['--lua-init=@fixture.lua'], spawn as never, {
      forceKill: async () => {},
      hostlists: () => ({
        tls: path.resolve('tls.txt'),
        youtube: path.resolve('youtube.txt'),
        quic: path.resolve('quic.txt'),
        exclude: null,
      }),
      ...options,
    }),
    children,
    spawn,
  };
}

describe('engine integrity check', () => {
  const sum = (text: string) => createHash('sha256').update(text).digest('hex');
  it('spawns only after the pinned files match', async () => {
    const root = await fixture();
    const { engine, spawn, children } = harness(root, { integrity: { 'winws2.exe': sum('not executed') } });
    const started = engine.start('mock-a', new AbortController().signal);
    await vi.waitFor(() => expect(children.length).toBe(1));
    children[0].spawn();
    await started;
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('refuses to spawn a modified engine with a clear message', async () => {
    const root = await fixture();
    const { engine, spawn } = harness(root, { integrity: { 'winws2.exe': sum('original') } });
    await expect(engine.start('mock-a', new AbortController().signal)).rejects.toThrow(/проверку целостности/);
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('engine orphan cleanup', () => {
  it('ends an orphaned winws2 before spawning and records the new pid', async () => {
    const root = await fixture();
    const pidFile = path.join(root, 'winws2.pid');
    const reapOrphan = vi.fn(async () => true);
    const { engine, children } = harness(root, { pidFile, reapOrphan });
    const started = engine.start('mock-a', new AbortController().signal);
    await vi.waitFor(() => expect(children.length).toBe(1));
    children[0].spawn();
    await started;
    expect(reapOrphan).toHaveBeenCalledWith(pidFile, path.join(root, 'winws2.exe'));
    await vi.waitFor(async () => expect((await readFile(pidFile, 'utf8')).trim()).toBe('4242'));
  });
});

describe('engine stop', () => {
  async function running(options: Parameters<typeof createEngineProcessWith>[3] = {}) {
    const h = harness(await fixture(), {
      stopTimeoutMs: 10,
      forceTimeoutMs: 10,
      forceKill: async () => {},
      ...options,
    });
    const started = h.engine.start('mock-a', new AbortController().signal);
    await vi.waitFor(() => expect(h.children.length).toBe(1));
    h.children[0].ignoreKill = true;
    h.children[0].spawn();
    await started;
    return h;
  }

  it('force-kills a process that ignores the first kill, then allows a new start', async () => {
    const h = await running();
    await h.engine.stop();
    expect(h.children[0].signals).toEqual([undefined, 'SIGKILL']);
    expect(h.engine.isRunning()).toBe(false);
    const again = h.engine.start('mock-a', new AbortController().signal);
    await vi.waitFor(() => expect(h.children.length).toBe(2));
    h.children[1].spawn();
    await again;
    expect(h.spawn).toHaveBeenCalledTimes(2);
  });

  it('keeps the Windows engine tracked when both kill signals emit errors', async () => {
    const forceKill = vi.fn(async () => {});
    const h = await running({ forceKill });
    const child = h.children[0];
    child.kill = () => {
      child.emit('error', new Error('kill EPERM'));
      return false;
    };
    await expect(h.engine.stop()).rejects.toThrow('Не удалось остановить');
    expect(forceKill).toHaveBeenCalledWith(child.pid);
    expect(h.engine.isRunning()).toBe(true);
    await expect(h.engine.start('mock-a', new AbortController().signal)).rejects.toThrow('уже запущен');
    child.exit();
    expect(h.engine.isRunning()).toBe(false);
  });

  it('keeps tracking a process that survives the force-kill and never starts a second one', async () => {
    const forceKill = vi.fn(async () => {});
    const h = await running({ forceKill });
    h.children[0].kill = () => true; // survives everything
    await expect(h.engine.stop()).rejects.toThrow(/Не удалось остановить/);
    expect(forceKill).toHaveBeenCalledWith(4242);
    expect(h.engine.isRunning()).toBe(true);
    await expect(h.engine.start('mock-a', new AbortController().signal)).rejects.toThrow(/уже запущен/);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    h.children[0].exit(0); // it finally dies: the engine is free again
    expect(h.engine.isRunning()).toBe(false);
  });
});

describe('engine process lifecycle', () => {
  it.skipIf(process.platform !== 'darwin')('runs bundled tpws locally with hostlists and stops cleanly', async () => {
    const root = path.resolve('resources/macos');
    const hostlist = path.join(os.tmpdir(), `tpws-host-${process.pid}.txt`);
    const exclude = path.join(os.tmpdir(), `tpws-exclude-${process.pid}.txt`);
    const pidFile = path.join(os.tmpdir(), `tpws-pid-${process.pid}.txt`);
    await writeFile(hostlist, 'example.com\n');
    await writeFile(exclude, 'excluded.example\n');
    // Let the application keep using its normal port while the test runs.
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!addr || typeof addr === 'string') throw new Error('Missing test port');
    const engine = createEngineProcessWith(root, [], spawnChild, {
      hostlists: () => ({ tls: hostlist, youtube: hostlist, quic: hostlist, exclude }),
      macos: true,
      macProxyPort: addr.port,
      pidFile,
    });
    try {
      await engine.start('mac-tlsrec-3', new AbortController().signal);
      expect(engine.isRunning()).toBe(true);
      await vi.waitFor(async () => expect(Number((await readFile(pidFile, 'utf8')).trim())).toBeGreaterThan(1));
      await engine.stop();
      expect(engine.isRunning()).toBe(false);
      await vi.waitFor(async () => expect(await readFile(pidFile).catch(() => null)).toBeNull());
    } finally {
      await engine.dispose();
      await rm(hostlist, { force: true });
      await rm(exclude, { force: true });
      await rm(pidFile, { force: true });
    }
  });
  it.skipIf(process.platform !== 'darwin')('ends tpws orphaned by a crashed run before taking its port', async () => {
    const root = path.resolve('resources/macos');
    const hostlist = path.join(os.tmpdir(), `tpws-orphan-host-${process.pid}.txt`);
    const pidFile = path.join(os.tmpdir(), `tpws-orphan-pid-${process.pid}.txt`);
    await writeFile(hostlist, 'example.com\n');
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    const port = address.port;
    const orphan = spawnChild(
      path.join(root, 'tpws'),
      ['--tlsrec=midsld', '--socks', '--bind-addr=127.0.0.1', `--port=${port}`, `--hostlist=${hostlist}`],
      { stdio: 'ignore' },
    );
    const engine = createEngineProcessWith(root, [], spawnChild, {
      hostlists: () => ({ tls: hostlist, youtube: hostlist, quic: hostlist, exclude: null }),
      macos: true,
      macProxyPort: port,
      pidFile,
    });
    try {
      await writeFile(pidFile, `${orphan.pid}\n`);
      await vi.waitFor(() => expect(orphan.pid).toBeGreaterThan(1));
      await new Promise((resolve) => setTimeout(resolve, 300));
      const gone = new Promise<void>((resolve) => orphan.once('exit', () => resolve()));
      await engine.start('mac-tlsrec-3', new AbortController().signal);
      await gone;
      expect(engine.isRunning()).toBe(true);
    } finally {
      orphan.kill('SIGKILL');
      await engine.dispose();
      await rm(hostlist, { force: true });
      await rm(pidFile, { force: true });
    }
  });
  it('starts only an allowlisted strategy with fixed executable/cwd and reports exit', async () => {
    const root = await fixture();
    const { engine, children, spawn } = harness(root);
    const controller = new AbortController();
    const exited = vi.fn();
    engine.onExit(exited);
    const pending = engine.start('mock-a', controller.signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    children[0].spawn();
    await pending;
    expect(spawn).toHaveBeenCalledWith(
      path.join(root, 'winws2.exe'),
      [
        expect.stringMatching(/^--wf-raw-filter=.*172\.19\.0\.1.*fdfe:dcba:9876::1/),
        '--lua-init=@fixture.lua',
        '--mock=a',
      ],
      expect.objectContaining({ cwd: root, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }),
    );
    expect(engine.isRunning()).toBe(true);
    children[0].exit(7);
    expect(exited).toHaveBeenCalledWith(7);
    expect(engine.isRunning()).toBe(false);
    await engine.dispose();
  });
  it('starts a strategy of the automatic search with its validated arguments and refuses a rejected one', async () => {
    const root = await fixture();
    const { engine, children, spawn } = harness(root);
    const controller = new AbortController();
    const pending = engine.start('auto-12345678', controller.signal, {
      name: 'Found',
      args: ['--lua-desync=multisplit:pos=midsld'],
    });
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    children[0].spawn();
    await pending;
    expect(spawn).toHaveBeenCalledWith(
      path.join(root, 'winws2.exe'),
      [expect.stringContaining('--wf-raw-filter='), '--lua-init=@fixture.lua', '--lua-desync=multisplit:pos=midsld'],
      expect.objectContaining({ shell: false }),
    );
    children[0].exit(0);
    await expect(
      engine.start('auto-12345678', controller.signal, { name: 'Bad', args: ['--rejected'] }),
    ).rejects.toThrow('не прошли проверку');
    expect(spawn).toHaveBeenCalledOnce();
    await engine.dispose();
  });
  it('rejects unknown IDs and concurrent starts without spawning arbitrary commands', async () => {
    const root = await fixture();
    const { engine, spawn } = harness(root);
    const controller = new AbortController();
    await expect(engine.start('C:\\arbitrary.exe', controller.signal)).rejects.toThrow('Неизвестная стратегия');
    expect(spawn).not.toHaveBeenCalled();
    await engine.dispose();
  });
  it('cancels while spawn is pending and stops only its own child', async () => {
    const root = await fixture();
    const { engine, children, spawn } = harness(root);
    const controller = new AbortController();
    const pending = engine.start('mock-a', controller.signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    controller.abort();
    expect(children[0].killed).toBe(true);
    children[0].exit(null);
    await expect(pending).rejects.toThrow('отменён');
    expect(engine.isRunning()).toBe(false);
    await engine.dispose();
  });
  it('rejects an early child error, disposes idempotently and rejects later starts', async () => {
    const root = await fixture();
    const { engine, children, spawn } = harness(root);
    const controller = new AbortController();
    const pending = engine.start('mock-b', controller.signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    children[0].emit('error', new Error('fixture spawn failure'));
    await expect(pending).rejects.toThrow('Не удалось запустить');
    await engine.dispose();
    await engine.dispose();
    await expect(engine.start('mock-a', new AbortController().signal)).rejects.toThrow('завершено');
  });
  it('fails closed without spawning when administrator rights are missing', async () => {
    const root = await fixture();
    const { engine, spawn } = harness(root, { ensureElevated: async () => false });
    await expect(engine.start('mock-a', new AbortController().signal)).rejects.toThrow(NOT_ELEVATED_MESSAGE);
    expect(spawn).not.toHaveBeenCalled();
    expect(engine.isRunning()).toBe(false);
    await engine.dispose();
  });
  it('spawns when elevated and allows a retry after a failed elevation check', async () => {
    const root = await fixture();
    let elevated = false;
    const { engine, children, spawn } = harness(root, { ensureElevated: async () => elevated });
    await expect(engine.start('mock-a', new AbortController().signal)).rejects.toThrow(NOT_ELEVATED_MESSAGE);
    elevated = true;
    const pending = engine.start('mock-a', new AbortController().signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    children[0].spawn();
    await pending;
    expect(engine.isRunning()).toBe(true);
    const disposed = engine.dispose();
    children[0].exit(null);
    await disposed;
  });
  it('captures stdout/stderr in a bounded log instead of discarding it', async () => {
    const root = await fixture();
    const { engine, children, spawn } = harness(root, { logLines: 5 });
    const live: string[] = [];
    engine.onLog((line) => live.push(line));
    const pending = engine.start('mock-a', new AbortController().signal);
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    children[0].spawn();
    await pending;
    children[0].stdout.write('windivert: opened\nsecond ');
    children[0].stdout.write('line\n');
    children[0].stderr.write('error: filter failed\r\n');
    await vi.waitFor(() => expect(engine.getLog()).toContain('error: filter failed'));
    expect(engine.getLog()).toEqual(expect.arrayContaining(['windivert: opened', 'second line']));
    children[0].stdout.write('unterminated tail');
    await vi.waitFor(() => expect(children[0].stdout.readableLength).toBe(0));
    children[0].exit(1);
    children[0].emit('close', 1, null);
    expect(engine.getLog().at(-1)).toContain('код 1');
    expect(engine.getLog()).toContain('unterminated tail');
    expect(engine.getLog().length).toBeLessThanOrEqual(5);
    expect(live).toContain('windivert: opened');
    await engine.dispose();
  });
});

it('rejects unknown and generated macOS strategies before launching any process', async () => {
  const { engine, spawn } = harness(await fixture(), { macos: true });
  try {
    await expect(engine.start('mock-a', new AbortController().signal)).rejects.toThrow('Неизвестная');
    await expect(
      engine.start('mac-tlsrec-1', new AbortController().signal, { name: 'test', args: ['--port=1'] }),
    ).rejects.toThrow('tpws');
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    await engine.dispose();
  }
});

describe('engine readiness', () => {
  const ready = { readyPattern: /windivert initialized/i, readyTimeoutMs: 200 };

  it("waits for the engine's ready line, even when it arrives in two chunks", async () => {
    const root = await fixture();
    const { engine, children } = harness(root, ready);
    let resolved = false;
    const started = engine.start('mock-a', new AbortController().signal).then(() => (resolved = true));
    await vi.waitFor(() => expect(children.length).toBe(1));
    children[0].spawn();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(resolved).toBe(false);
    children[0].stdout.write('windivert init');
    children[0].stdout.write('ialized. capture is started.\n');
    await started;
    expect(engine.readyConfirmed?.()).toBe(true);
    expect(engine.getLog().some((line) => line.includes('движок готов'))).toBe(true);
  });

  it('goes on after the timeout without confirming readiness', async () => {
    const root = await fixture();
    const { engine, children } = harness(root, ready);
    const started = engine.start('mock-a', new AbortController().signal);
    await vi.waitFor(() => expect(children.length).toBe(1));
    children[0].spawn();
    await started;
    expect(engine.readyConfirmed?.()).toBe(false);
    expect(engine.getLog().some((line) => line.includes('не сообщил о готовности'))).toBe(true);
  });

  it('fails when the engine exits before it is ready', async () => {
    const root = await fixture();
    const { engine, children } = harness(root, ready);
    const started = engine.start('mock-a', new AbortController().signal);
    await vi.waitFor(() => expect(children.length).toBe(1));
    children[0].spawn();
    children[0].exit(1);
    await expect(started).rejects.toThrow('Движок завершился до подтверждения запуска.');
  });
});

it('loads the auto modules in order and keeps split Lua events out of the public log', async () => {
  const domainSearch = { seedArgs: () => ["--lua-init=fkb_seeds = {['test.example']=3}"], observe: vi.fn() };
  const { engine, children, spawn } = harness(await fixture(), { domainSearch });
  const started = engine.start('domain-auto', new AbortController().signal);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  children[0].spawn();
  await started;
  const args = (spawn.mock.calls[0] as unknown as [string, string[]])[1];
  expect(args.findIndex((arg) => arg.endsWith('zapret-auto.lua'))).toBeGreaterThan(
    args.indexOf('--lua-init=@fixture.lua'),
  );
  expect(args.findIndex((arg) => arg.endsWith('fkb-auto.lua'))).toBeGreaterThan(
    args.indexOf(domainSearch.seedArgs()[0]),
  );
  children[0].stdout.write('FKB_O');
  children[0].stdout.write('K test.example 3\r\nready\n');
  expect(domainSearch.observe).toHaveBeenCalledWith('FKB_OK test.example 3');
  expect(engine.getLog().join(' ')).not.toContain('test.example');
  children[0].exit();
  await engine.stop();
});

it('waits for the application guard and resolves only traffic from the current engine', async () => {
  const owner = {
    lookup: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
    close: vi.fn(),
    closed: false,
  };
  const flowOwner = vi.fn(async () => owner);
  const { engine, children, spawn } = harness(await fixture(), { flowOwner, readyPattern: /windivert initialized/i });
  const scope = { files: ['C:\\Apps\\Demo.exe'], exclude: true, onMatch: vi.fn(), onStrategy: vi.fn() };
  const controller = new AbortController();
  const started = engine.start('app-auto', controller.signal, undefined, scope);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  const child = children[0];
  child.spawn();
  child.stdout.write('windivert initialized\r\nFKB_L');
  expect(engine.readyConfirmed?.()).toBe(false);
  child.stdout.write('INK\nFKB_APP_READY\n');
  await started;
  expect(child.stdin.read().toString()).toBe('1\n');
  expect(flowOwner).toHaveBeenCalledWith(scope.files, controller.signal);
  expect(JSON.stringify(spawn.mock.calls)).not.toContain('Demo.exe');
  const tuple = 'tcp4 7f000001 51122 7f000001 443';
  child.stdout.write('FKB_FLOW ' + tuple + '\n');
  await vi.waitFor(() => expect(scope.onMatch).toHaveBeenCalledOnce());
  expect(owner.lookup).toHaveBeenCalledWith(tuple, scope.exclude);
  expect(child.stdin.read().toString()).toBe('1\n');
  child.stdout.write('FKB_FLOW ' + tuple + '\nFKB_OK private.example 4\n');
  await vi.waitFor(() => expect(child.stdin.readableLength).toBe(2));
  expect(child.stdin.read().toString()).toBe('0\n');
  expect(scope.onMatch).toHaveBeenCalledOnce();
  expect(scope.onStrategy).toHaveBeenCalledWith(4);
  expect(engine.getLog().join(' ')).not.toMatch(/7f000001|private.example/);
  child.exit();
  expect(owner.close).toHaveBeenCalled();
});

it('does not silently launch an unfiltered strategy when ownership lookup is unavailable', async () => {
  const { engine, spawn } = harness(await fixture(), {
    flowOwner: async () => {
      throw new Error('unavailable');
    },
  });
  await expect(
    engine.start('app-auto', new AbortController().signal, undefined, {
      files: ['C:\\Apps\\Demo.exe'],
      onMatch: vi.fn(),
    }),
  ).rejects.toThrow('unavailable');
  expect(spawn).not.toHaveBeenCalled();
});
