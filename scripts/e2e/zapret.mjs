// Windows end-to-end scenarios of zapret (winws2 + WinDivert). Run by .github/workflows/windows-e2e.yml.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  App,
  ARTIFACTS,
  APP_HOME,
  assert,
  curl,
  dumpFirewall,
  exec,
  finish,
  installApp,
  killPid,
  log,
  note,
  processes,
  pidAlive,
  ps,
  rpc,
  SYSTEM32,
  sleep,
  step,
  usage,
  waitFor,
  spawnUnattached,
} from './lib.mjs';

const CURL = path.join(SYSTEM32, 'curl.exe');
const SITES = [
  'https://example.com/',
  'https://www.cloudflare.com/',
  'https://github.com/',
  'https://www.microsoft.com/',
  'https://discord.com/',
  'https://www.youtube.com/',
];
const CYCLES = Number(process.env.FKB_E2E_CYCLES || 20);
const userData = 'C:\\Данные Блоков\\zapret профиль';

const winws2 = () => processes('winws2.exe');
const killAll = () => winws2().forEach((p) => killPid(p.ProcessId));
const ours = (list) =>
  list.filter((p) => p.ExecutablePath && p.ExecutablePath.toLowerCase().startsWith(APP_HOME.toLowerCase()));
const state = () => rpc('zapret.state');
const waitPhase = (phases, timeout = 120_000) =>
  waitFor(
    `zapret phase ${phases.join('/')}`,
    async () => {
      const s = await state();
      return phases.includes(s.phase) ? s : null;
    },
    { timeout, interval: 700 },
  );
/** The window and the launch update check must finish before the app starts zapret on its own. */
const waitStartup = (timeout = 60_000) =>
  waitFor('the application startup (window and update check)', async () => (await rpc('info')).startup === 'done', {
    timeout,
    interval: 500,
  }).catch(async (error) => {
    throw new Error(`${error.message}; startup is "${(await rpc('info').catch(() => ({}))).startup}"`);
  });
const windivert = () => ps('sc.exe query WinDivert', { allowFail: true }).out.replace(/\s+/g, ' ');

function sweep(label) {
  const results = SITES.map((site) => ({ site, ...curl(CURL, site, { maxTime: 20, extra: ['-L'] }) }));
  log(`${label}: ` + results.map((r) => `${new URL(r.site).hostname}=${r.http || 'x' + r.code}`).join(' '));
  return results;
}

let app;
try {
  const exe = installApp();
  dumpFirewall('zapret-before');
  note('runner', `${exec(CURL, ['--version']).out.split('\n')[0]}; app exe ${exe}`);

  // Sites that open without any bypass must still open through every strategy; the others cannot be judged here.
  let baseline = [];
  await step('baseline: the sites open without the engine', () => {
    baseline = sweep('baseline')
      .filter((r) => r.ok)
      .map((r) => r.site);
    assert(baseline.length >= 3, `only ${baseline.length} of ${SITES.length} sites open at all`);
    return `${baseline.length}/${SITES.length} open`;
  });

  app = new App(exe, userData);
  await step('start the portable build from a Cyrillic folder with a space (manual zapret init)', async () => {
    await app.start({ manualInit: true });
    await waitStartup();
    const info = await rpc('info');
    assert(info.isPackaged, 'the build under test is not packaged');
    assert(
      /[А-Яа-я]/.test(info.execPath) && /\s/.test(info.execPath),
      `exe path is not Cyrillic with a space: ${info.execPath}`,
    );
    assert(/[А-Яа-я]/.test(info.userData), 'userData is not Cyrillic');
    return info.execPath;
  });

  let strategies = [];
  let engineRoot;
  let sampleArgs;
  await step('list the built-in strategies', async () => {
    const info = await rpc('zapret.strategies');
    strategies = info.strategies;
    engineRoot = info.root;
    sampleArgs = strategies.find((x) => x.id === 'flowseal-general').args;
    assert(info.luaInit >= 2, 'no lua init arguments');
    assert(strategies.length >= 10, `only ${strategies.length} strategies`);
    for (const s of strategies) {
      assert(
        s.args.some((a) => a.startsWith('--lua-init=@')),
        `${s.id}: no --lua-init`,
      );
      assert(
        s.args.some((a) => a.startsWith('--blob=')),
        `${s.id}: no --blob`,
      );
      assert(
        s.args.some((a) => /[А-Яа-я]/.test(a)),
        `${s.id}: no Cyrillic path in the arguments`,
      );
    }
    return strategies.map((s) => s.id).join(', ');
  });

  // Strategies of the engine itself, in addition to the table above. Sites the engine does not target (the first four)
  // must open through every strategy. Discord and YouTube are what the strategies are built for: on a network without
  // a censor some CDNs answer a fake packet with a reset, so those two are measured and reported, not required.
  const CONTROLS = [
    'https://example.com/',
    'https://www.cloudflare.com/',
    'https://github.com/',
    'https://www.microsoft.com/',
  ];
  const ids = [...strategies.map((s) => s.id), 'domain-auto', 'preset2'];
  const targetOutcome = {};
  for (const id of ids) {
    await step(`strategy ${id}: starts, stays up, HTTPS to other sites still works`, async () => {
      assert((await state()).phase !== 'on', 'orchestrator already running');
      const began = Date.now();
      try {
        const started = await rpc('zapret.runStrategy', { id });
        assert(started.running, 'engine is not running after start');
        const running = ours(winws2());
        assert(running.length === 1, `expected one winws2.exe, found ${running.length}`);
        assert(
          /windivert initialized/i.test((await rpc('zapret.engineLog')).join('\n')),
          'no "windivert initialized" in the engine log',
        );
        await sleep(2000);
        assert(pidAlive(running[0].ProcessId), 'winws2 died within two seconds');
        const all = sweep(`through ${id}`);
        targetOutcome[id] = all
          .filter((r) => !CONTROLS.includes(r.site))
          .map((r) => `${new URL(r.site).hostname}=${r.http || 'x' + r.code}`)
          .join(' ');
        // A control that fails is asked once more: some of these sites time out now and then even with no engine.
        const broken = all
          .filter((r) => CONTROLS.includes(r.site) && baseline.includes(r.site) && !r.ok)
          .filter((r) => !curl(CURL, r.site, { maxTime: 20, extra: ['-L'] }).ok);
        // A strategy that breaks HTTPS breaks every site; one control that times out twice is the network's own flake
        // (microsoft.com does it now and then with no engine at all), so it is recorded and not counted.
        const detail = broken.map((r) => r.site + ' ' + (r.http || r.err.slice(0, 80))).join('; ');
        assert(broken.length < 2, `broken through the engine: ${detail}`);
        if (broken.length) note(`a control site flaked through ${id}`, detail);
        return `${started.ready ? 'ready' : 'no ready line'}, ${Date.now() - began} ms; ${targetOutcome[id]}`;
      } finally {
        writeFileSync(
          path.join(ARTIFACTS, `engine-log-${id}.txt`),
          (await rpc('zapret.engineLog').catch(() => [])).join('\n'),
        );
        await rpc('zapret.stopStrategy').catch(() => undefined);
        await waitFor('winws2 to exit', () => ours(winws2()).length === 0, { timeout: 15_000 }).catch(() => killAll());
      }
    });
  }
  note('Discord and YouTube through each strategy (a network without a censor)', JSON.stringify(targetOutcome));
  await step('an engine log line of the last strategy shows the Cyrillic path was read', async () => {
    const lines = (await rpc('zapret.engineLog')).join('\n');
    assert(
      !/cannot open|can't open|no such file|ошибк/i.test(lines),
      'the engine reported a file problem: ' + lines.slice(0, 400),
    );
  });

  // A selection needs a checked service that survives the engine. Discord and YouTube may not on this network, so the
  // run checks one custom service instead (the engine still treats its domain like any other target).
  await step('settings: check one custom service instead of Discord and YouTube', async () => {
    const r = await rpc('zapret.updateSettings', {
      settings: {
        builtin: { discord: false, youtube: false },
        services: [
          {
            id: 'e2e-example',
            name: 'E2E example',
            domains: ['example.com'],
            url: 'https://example.com/',
            enabled: true,
          },
        ],
        exclusions: [],
        checkUpdates: false,
        autoSearch: 'fast',
      },
    });
    assert(r.ok, 'settings were refused: ' + JSON.stringify(r.issues));
  });

  // ---- cycles of the orchestrator: no leaks of processes, handles, the driver ------------------------------------
  await step(`${CYCLES} cycles of enabling and disabling`, async () => {
    const timings = [];
    let base;
    for (let i = 1; i <= CYCLES; i++) {
      const began = Date.now();
      const on = await rpc('zapret.setEnabled', { enabled: true });
      assert(on.phase === 'on', `cycle ${i}: phase ${on.phase} (${on.detail})`);
      assert(ours(winws2()).length === 1, `cycle ${i}: winws2 count ${ours(winws2()).length} while on`);
      const off = await rpc('zapret.setEnabled', { enabled: false });
      assert(off.phase === 'off', `cycle ${i}: phase ${off.phase} after disable`);
      await waitFor(`cycle ${i}: winws2 gone`, () => winws2().length === 0, { timeout: 15_000 });
      const u = usage(app.pid);
      if (i === 2) base = u;
      timings.push(Date.now() - began);
      log(`cycle ${i}: ${Date.now() - began} ms, handles ${u.handles}, threads ${u.threads}, ${u.ws} MB`);
    }
    const last = usage(app.pid);
    assert(last.handles - base.handles <= 60, `handles grew from ${base.handles} to ${last.handles}`);
    assert(last.threads - base.threads <= 20, `threads grew from ${base.threads} to ${last.threads}`);
    const kids = processes('winws2.exe', 'sing-box.exe');
    assert(kids.length === 0, `leftover engine processes: ${kids.map((p) => p.Name + ' ' + p.ProcessId)}`);
    const driver = windivert();
    note('WinDivert service after the cycles', driver || 'not installed');
    return `avg ${Math.round(timings.reduce((a, b) => a + b, 0) / timings.length)} ms/cycle, handles ${base.handles}->${last.handles}`;
  });

  // ---- killing the engine ------------------------------------------------------------------------------------------
  let savedStrategy = null;
  await step('winws2 is killed: the app notices, leaves no process, and can enable again', async () => {
    const on = await rpc('zapret.setEnabled', { enabled: true });
    assert(on.phase === 'on', `phase ${on.phase}`);
    savedStrategy = on.strategy;
    const [engine] = ours(winws2());
    killPid(engine.ProcessId);
    const after = await waitPhase(['error', 'off'], 20_000);
    assert(after.phase === 'error', `phase after the kill: ${after.phase}`);
    assert(ours(winws2()).length === 0, 'a winws2 survived');
    const again = await rpc('zapret.setEnabled', { enabled: true });
    assert(again.phase === 'on', `could not enable again: ${again.phase} ${again.detail}`);
    assert(ours(winws2()).length === 1, 'no engine after enabling again');
    savedStrategy = again.strategy;
    return `error state: "${after.detail}"`;
  });

  // ---- killing the app ---------------------------------------------------------------------------------------------
  let orphan;
  await step('the app is killed: note whether its engine lingers; leave an orphan for the next start', async () => {
    assert((await state()).phase === 'on', 'not on before the kill');
    const [engine] = ours(winws2());
    assert(engine, 'no engine to orphan');
    assert(
      readFileSync(path.join(userData, 'winws2.pid'), 'utf8').trim() === String(engine.ProcessId),
      'the pid file does not name the engine',
    );
    app.crash();
    await app.waitGone();
    await sleep(3000);
    const survived = pidAlive(engine.ProcessId);
    note('engine after a crash of the app', survived ? 'it survived as an orphan' : 'it ended together with the app');
    if (survived) orphan = engine.ProcessId;
    else {
      // The engine did not outlive the app. The reaper still has to work for the cases where it does (a stuck pipe,
      // a hard kill of a busy engine), so make an orphan by hand: the same executable on its own, named by the pid
      // file the way the app writes it.
      orphan = spawnUnattached(path.join(engineRoot, 'winws2.exe'), sampleArgs, engineRoot);
      await sleep(2000);
      assert(pidAlive(orphan), 'the hand-made orphan did not stay up');
      writeFileSync(path.join(userData, 'winws2.pid'), `${orphan}\n`);
    }
    app.saveLogs('zapret-after-crash');
    return `orphan ${orphan}`;
  });

  await step('the next start removes the orphan and resumes the saved strategy', async () => {
    app = new App(exe, userData);
    await app.start();
    await waitStartup();
    const s = await waitPhase(['on', 'error'], 150_000);
    assert(s.phase === 'on', `after the restart: ${s.phase} ${s.detail}`);
    assert(!pidAlive(orphan), `the orphan ${orphan} still runs`);
    const running = ours(winws2());
    assert(
      running.length === 1 && running[0].ProcessId !== orphan,
      `engines after the restart: ${running.map((p) => p.ProcessId)}`,
    );
    assert(s.strategy === savedStrategy, `strategy "${s.strategy}" differs from the saved "${savedStrategy}"`);
    const prefs = JSON.parse(readFileSync(path.join(userData, 'preferences.json'), 'utf8'));
    return `orphan ${orphan} removed, strategy "${s.strategy}", saved ${prefs.lastStrategy}`;
  });

  await step('a restart on the saved strategy: quit and start again', async () => {
    const exit = await app.quit();
    await waitFor('engine to stop with the app', () => ours(winws2()).length === 0, { timeout: 15_000 });
    app = new App(exe, userData);
    await app.start();
    await waitStartup();
    const s = await waitPhase(['on', 'error'], 150_000);
    assert(s.phase === 'on', `after the restart: ${s.phase} ${s.detail}`);
    assert(s.strategy === savedStrategy, `strategy "${s.strategy}" differs from "${savedStrategy}"`);
    return `first exit code ${exit.code}`;
  });

  await step('orderly exit: no processes left, no WinDivert holders', async () => {
    await app.quit();
    await waitFor('engine to stop', () => processes('winws2.exe', 'sing-box.exe').length === 0, { timeout: 20_000 });
    const left = processes('F__K Blocks.exe');
    assert(left.length === 0, `application processes left: ${left.map((p) => p.ProcessId)}`);
    note('WinDivert service after exit', windivert() || 'not installed');
  });
} catch (error) {
  log(`fatal: ${error instanceof Error ? error.stack : error}`);
  await step('no fatal error', () => {
    throw error;
  });
} finally {
  try {
    app?.saveLogs('zapret');
    if (app?.pid && pidAlive(app.pid)) killPid(app.pid, { tree: true });
    for (const p of processes('winws2.exe')) killPid(p.ProcessId);
    dumpFirewall('zapret-after');
    ps(
      `Get-Process | Select-Object Id, ProcessName, HandleCount | Export-Csv -LiteralPath $env:FKB_OUT -NoTypeInformation`,
      {
        env: { FKB_OUT: path.join(ARTIFACTS, 'zapret-processes-end.csv') },
        allowFail: true,
      },
    );
  } catch (error) {
    log(`cleanup: ${error}`);
  }
  finish();
}
