import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildSupervisorCommand,
  createMacTunEngine,
  ELEVATION_CANCELLED,
  MAC_TUN_SCRIPT,
  shellQuote,
  type ElevatedRunner,
} from './vpn-mac-engine';

const SHA = 'a'.repeat(64);
const READY = /sing-box started/;
const guard = { host: '192.0.2.1', port: 443 };
let base: string;
let root: string;
let run: string;
let config: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'fkb-mac-vpn-'));
  root = path.join(base, 'engine');
  run = path.join(base, 'run');
  config = path.join(run, 'sing-box.json');
  await mkdir(root);
  await mkdir(run);
  await writeFile(path.join(root, 'sing-box'), 'binary', { mode: 0o700 });
  await writeFile(config, '{}');
});
afterEach(() => rm(base, { recursive: true, force: true }));

const spec = (extra: object = {}) => ({
  executable: 'sing-box',
  args: ['run', '-c', config, '--disable-color'],
  readyPattern: READY,
  ...extra,
});

/** A supervisor stand-in: records the command, writes the pid and the log lines the real script would produce. */
function fakeSupervisor(lines: string[] = ['INFO sing-box started (0.2s)']) {
  const alive = new Set<number>();
  const commands: string[] = [];
  const elevate: ElevatedRunner = vi.fn((command: string) => {
    commands.push(command);
    if (command.startsWith('/bin/kill -TERM')) {
      alive.clear();
      return { done: Promise.resolve({ code: 0, output: '' }) };
    }
    // The real command stays in the foreground until the VPN has stopped: `done` does not settle meanwhile.
    void (async () => {
      alive.add(4242);
      await writeFile(path.join(run, 'sing-box.pid'), '4242\n');
      for (const line of lines) await appendFile(path.join(run, 'sing-box.log'), line + '\n');
    })();
    return { done: new Promise<{ code: number | null; output: string }>(() => {}) };
  });
  return { alive, commands, elevate };
}

function engine(fake: ReturnType<typeof fakeSupervisor>, extra: object = {}) {
  return createMacTunEngine({
    engineRoot: root,
    runDirectory: run,
    sha256: () => SHA,
    checker: { runOnce: async () => ({ code: 0, output: [] }) },
    appPid: 777,
    elevate: fake.elevate,
    isAlive: (pid) => fake.alive.has(pid),
    pollMs: 10,
    readyTimeoutMs: 400,
    stopTimeoutMs: 600,
    ...extra,
  });
}

describe('supervisor command', () => {
  it('quotes every argument and runs the fixed script in the foreground', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    const command = buildSupervisorCommand([
      '1',
      '/a b/stop',
      '/log',
      '/pid',
      '/exit',
      '/e/sing-box',
      SHA,
      "/c/it's.json",
    ]);
    expect(command).toMatch(/^\/bin\/sh -c '/);
    expect(command).toContain(`'/c/it'\\''s.json'`);
    // Foreground: a background job does not outlive `do shell script … with administrator privileges`.
    expect(command).not.toMatch(/&\s*$/);
  });

  it.skipIf(process.platform === 'win32')(
    'arms the dedicated PF anchor before starting and holds it until explicit release',
    () => {
      const args = ['777', '/stop', '/log', '/pid', '/exit', '/bin/sing-box', SHA, '/config'];
      const command = buildSupervisorCommand(args, guard);
      expect(buildSupervisorCommand(args)).not.toContain('/sbin/pfctl');
      // Parse the shell payload without executing any of its commands.
      const script = command.slice("/bin/sh -c '".length, command.lastIndexOf("' fkb-vpn ")).replaceAll("'\\''", "'");
      execFileSync('/bin/sh', ['-n', '-c', script]);
      expect(script).toContain('to 192.0.2.1 port = 443 user root');
      expect(script).toContain('fkb-supervisor: protected');
      const order = [
        '/sbin/pfctl -E',
        '"$DIR/sing-box" run',
        'fkb_allow_tun "$CHILD"',
        'echo "$?" > "$EXITF"',
        'while /bin/kill -0 "$APPPID"',
        'finish\nexit 0',
      ];
      let cursor = -1;
      for (const step of order) {
        const offset = script.indexOf(step, cursor + 1);
        expect(offset, step).toBeGreaterThan(cursor);
        cursor = offset;
      }
      expect(() => buildSupervisorCommand(args, { host: '192.0.2.1;exit', port: 443 })).toThrow();
    },
  );

  it('refuses a wrong number of arguments or control characters', () => {
    expect(() => buildSupervisorCommand(['1'])).toThrow();
    expect(() => buildSupervisorCommand(['1', '2', '3', '4', '5', '6', '7', 'x\ny'])).toThrow();
  });

  it('is valid shell, checks the copied binary against the pin and stops on stop file, app exit or engine exit', () => {
    execFileSync('/bin/sh', ['-n', '-c', MAC_TUN_SCRIPT]);
    expect(MAC_TUN_SCRIPT).toContain('shasum -a 256 "$DIR/sing-box"');
    expect(MAC_TUN_SCRIPT).toContain('kill -0 "$APPPID"');
    expect(MAC_TUN_SCRIPT).toContain('[ ! -e "$STOP" ]');
    expect(MAC_TUN_SCRIPT).toContain('kill -TERM "$CHILD"');
    expect(MAC_TUN_SCRIPT).toContain('/bin/rm -rf "$DIR"');
  });
});

describe('supervisor script', () => {
  // Runs the real script as the current user with a stand-in engine (a shell script), without root.
  it.skipIf(process.platform === 'win32')(
    'runs the pinned engine, writes pid, log and exit code and ends it when the stop file appears',
    async () => {
      const bin = path.join(root, 'sing-box');
      await writeFile(
        bin,
        '#!/bin/sh\necho "INFO sing-box started (0.1s)"\ntrap "echo got-term; exit 0" TERM\nwhile true; do sleep 0.2; done\n',
        { mode: 0o700 },
      );
      const sha = execFileSync('/usr/bin/shasum', ['-a', '256', bin]).toString().split(' ')[0];
      const files = ['stop', 'log', 'pid', 'exit'].map((name) => path.join(run, `sing-box.${name}`));
      await writeFile(files[1], '');
      // /var/run is root-only; the temp directory stands in for it by overriding mktemp through PATH is overkill,
      // so patch the one path in the script text.
      const script = MAC_TUN_SCRIPT.replace('/var/run/fkb-vpn', path.join(base, 'fkb-vpn'));
      const { spawn } = await import('node:child_process');
      const child = spawn(
        '/bin/sh',
        ['-c', script, 'x', String(process.pid), files[0], files[1], files[2], files[3], bin, sha, config],
        {
          stdio: 'ignore',
        },
      );
      const exited = new Promise((resolve) => child.once('exit', resolve));
      for (let i = 0; i < 50 && !(await readFile(files[1], 'utf8')).includes('started'); i++)
        await new Promise((r) => setTimeout(r, 100));
      expect(await readFile(files[1], 'utf8')).toContain('sing-box started');
      expect(Number((await readFile(files[2], 'utf8')).trim())).toBe(child.pid);
      await writeFile(files[0], '');
      await exited;
      expect((await readFile(files[3], 'utf8')).trim()).toBe('0');
      expect(await readFile(files[1], 'utf8')).toContain('got-term');
      expect(existsSync(path.join(base, 'fkb-vpn'))).toBe(false);
    },
    20_000,
  );

  it.skipIf(process.platform === 'win32')('refuses an engine whose checksum differs from the pin', async () => {
    const files = ['stop', 'log', 'pid', 'exit'].map((name) => path.join(run, `sing-box.${name}`));
    const script = MAC_TUN_SCRIPT.replace('/var/run/fkb-vpn', path.join(base, 'fkb-vpn'));
    const result = (await import('node:child_process')).spawnSync('/bin/sh', [
      '-c',
      script,
      'x',
      String(process.pid),
      files[0],
      files[1],
      files[2],
      files[3],
      path.join(root, 'sing-box'),
      SHA,
      config,
    ]);
    expect(result.status).toBe(73);
    expect((await readFile(files[3], 'utf8')).trim()).toBe('73');
  });
});

describe('macOS TUN engine', () => {
  it('starts through the administrator dialog and resolves when the engine reports it started', async () => {
    const fake = fakeSupervisor();
    const e = engine(fake);
    await e.start(spec(), new AbortController().signal);
    expect(e.isRunning()).toBe(true);
    expect(fake.commands).toHaveLength(1);
    expect(fake.commands[0]).toContain(`'${path.join(run, 'sing-box.stop')}'`);
    expect(fake.commands[0]).toContain(`'${SHA}'`);
    // Root reads a copy made by the app, not the file in the bundle (which may sit in a protected folder).
    expect(fake.commands[0]).toContain(`'${path.join(run, 'sing-box-engine')}'`);
    expect(existsSync(path.join(run, 'sing-box-engine'))).toBe(false);
    expect(fake.commands[0]).toContain(`'777'`);
    expect(e.getLog().join('\n')).toContain('sing-box started');
    await e.stop();
  });

  it('waits for the PF marker even when sing-box already reports ready', async () => {
    const fake = fakeSupervisor();
    const e = engine(fake, { readyTimeoutMs: 3000 });
    const ready = vi.fn();
    const start = e.start(spec({ macKillSwitch: guard }), new AbortController().signal).then(ready);
    try {
      await vi.waitFor(() => expect(e.getLog().join(' ')).toContain('sing-box started'));
      expect(ready).not.toHaveBeenCalled();
      await appendFile(path.join(run, 'sing-box.log'), 'fkb-supervisor: protected\n');
      await start;
      expect(ready).toHaveBeenCalledTimes(1);
    } finally {
      fake.alive.clear();
      await e.stop();
    }
  });

  it('refuses to infer a protected tunnel from a ready timeout alone', async () => {
    const fake = fakeSupervisor();
    const e = engine(fake, { readyTimeoutMs: 100, stopTimeoutMs: 100 });
    await expect(e.start(spec({ macKillSwitch: guard }), new AbortController().signal)).rejects.toThrow('Kill Switch');
    expect(e.isRunning()).toBe(false);
  });

  it('reports the child exit once and keeps the PF supervisor until disconnect', async () => {
    const fake = fakeSupervisor(['fkb-supervisor: protected', 'INFO sing-box started']);
    const e = engine(fake);
    const exit = vi.fn();
    e.onExit(exit);
    try {
      await e.start(spec({ macKillSwitch: guard }), new AbortController().signal);
      await writeFile(path.join(run, 'sing-box.exit'), '9\n');
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(9));
      expect(e.isRunning()).toBe(true);
      expect(existsSync(path.join(run, 'sing-box.stop'))).toBe(false);
      const stop = e.stop();
      await vi.waitFor(() => expect(existsSync(path.join(run, 'sing-box.stop'))).toBe(true));
      fake.alive.clear();
      await stop;
      expect(exit).toHaveBeenCalledTimes(1);
      expect(e.isRunning()).toBe(false);
    } finally {
      fake.alive.clear();
      await e.stop();
    }
  });

  it('removes secrets and unwanted lines from the kept log', async () => {
    const fake = fakeSupervisor([
      'INFO connection to secret.example',
      'WARN token=hunter2 failed',
      'INFO sing-box started',
    ]);
    const e = engine(fake);
    await e.start(spec({ keepPattern: /WARN|sing-box started/, secrets: ['hunter2'] }), new AbortController().signal);
    const log = e.getLog().join('\n');
    expect(log).not.toContain('secret.example');
    expect(log).not.toContain('hunter2');
    expect(log).toContain('WARN');
    await e.stop();
  });

  it('stop writes the stop file and waits until the supervisor is gone, without a second password dialog', async () => {
    const fake = fakeSupervisor();
    const e = engine(fake);
    await e.start(spec(), new AbortController().signal);
    const stopping = e.stop();
    await vi.waitFor(() => expect(existsSync(path.join(run, 'sing-box.stop'))).toBe(true));
    fake.alive.clear();
    await stopping;
    expect(e.isRunning()).toBe(false);
    expect(fake.elevate).toHaveBeenCalledTimes(1);
  });

  it('asks for the password again only when the supervisor ignores the stop file', async () => {
    const fake = fakeSupervisor();
    const e = engine(fake, { stopTimeoutMs: 100 });
    await e.start(spec(), new AbortController().signal);
    await e.stop();
    expect(fake.commands.at(-1)).toBe('/bin/kill -TERM 4242');
    expect(e.isRunning()).toBe(false);
  });

  it('reports an exit the app did not ask for, with the exit code the supervisor wrote', async () => {
    const fake = fakeSupervisor();
    const e = engine(fake);
    const exits: Array<number | null> = [];
    e.onExit((code) => exits.push(code));
    await e.start(spec(), new AbortController().signal);
    await writeFile(path.join(run, 'sing-box.exit'), '1\n');
    fake.alive.clear();
    await vi.waitFor(() => expect(exits).toEqual([1]));
    expect(e.isRunning()).toBe(false);
    expect(existsSync(path.join(run, 'sing-box.pid'))).toBe(false);
    expect(e.getLog().at(-1)).toContain('код 1');
  });

  it('fails the start when the engine dies before it reports readiness', async () => {
    const fake = fakeSupervisor([]);
    const e = engine(fake);
    const started = e.start(spec(), new AbortController().signal);
    await vi.waitFor(() => expect(fake.alive.has(4242)).toBe(true));
    await writeFile(path.join(run, 'sing-box.exit'), '1\n');
    fake.alive.clear();
    await expect(started).rejects.toThrow('завершился до подтверждения');
    expect(e.isRunning()).toBe(false);
  });

  it('counts a silent but live engine as started after the ready timeout', async () => {
    const fake = fakeSupervisor([]);
    const e = engine(fake, { readyTimeoutMs: 80 });
    await e.start(spec(), new AbortController().signal);
    expect(e.isRunning()).toBe(true);
    await e.stop();
  });

  it('maps a cancelled password dialog to a clear message and leaves no control files', async () => {
    const e = createMacTunEngine({
      engineRoot: root,
      runDirectory: run,
      sha256: () => SHA,
      checker: { runOnce: async () => ({ code: 0, output: [] }) },
      elevate: () => ({ done: Promise.resolve({ code: 1, output: 'execution error: User canceled. (-128)' }) }),
    });
    await expect(e.start(spec(), new AbortController().signal)).rejects.toThrow(ELEVATION_CANCELLED);
    expect(existsSync(path.join(run, 'sing-box.log'))).toBe(false);
  });

  it('refuses an engine without a pinned checksum, a config outside -c and an engine path outside its folder', async () => {
    const fake = fakeSupervisor();
    const signal = new AbortController().signal;
    await expect(engine(fake, { sha256: () => undefined }).start(spec(), signal)).rejects.toThrow('целостности');
    await expect(engine(fake).start(spec({ args: ['run'] }), signal)).rejects.toThrow('конфигурации');
    await expect(engine(fake).start(spec({ executable: '../x' }), signal)).rejects.toThrow('Недопустимое имя');
    await writeFile(path.join(base, 'outside'), 'x', { mode: 0o700 });
    await rm(path.join(root, 'sing-box'));
    await symlink(path.join(base, 'outside'), path.join(root, 'sing-box'));
    await expect(engine(fake).start(spec(), signal)).rejects.toThrow('вне комплекта');
    expect(fake.elevate).not.toHaveBeenCalled();
  });

  it('asks a leftover supervisor of a crashed run to stop before starting again', async () => {
    const fake = fakeSupervisor();
    fake.alive.add(999);
    await writeFile(path.join(run, 'sing-box.pid'), '999\n');
    const e = engine(fake);
    const started = e.start(spec(), new AbortController().signal);
    await vi.waitFor(() => expect(existsSync(path.join(run, 'sing-box.stop'))).toBe(true));
    fake.alive.delete(999);
    await started;
    expect(fake.commands).toHaveLength(1);
    await e.stop();
  });

  it('runs the configuration check without privileges', async () => {
    const runOnce = vi.fn(async () => ({ code: 0, output: ['ok'] }));
    const e = engine(fakeSupervisor(), { checker: { runOnce } });
    await e.runOnce({ executable: 'sing-box', args: ['check', '-c', config] }, 1000);
    expect(runOnce).toHaveBeenCalledOnce();
  });
});
