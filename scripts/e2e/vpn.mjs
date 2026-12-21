// Windows end-to-end scenarios of the VPN, Sandbox and the kill switch. Run by .github/workflows/windows-e2e.yml.
//
// A local VLESS server (the same sing-box binary, run as a separate process) stands in for the VPN provider. Its route
// rule sends two addresses of the documentation ranges (203.0.113.10 and 2001:db8::10, never reachable on the real
// internet) to a small HTTP server on 127.0.0.1. So a program can fetch that page only through the tunnel; a program
// outside Sandbox gets no answer, and a request that returns the page proves which path it took.
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  App,
  APP_HOME,
  ARTIFACTS,
  assert,
  appFirewallRules,
  curl,
  dumpFirewall,
  exec,
  finish,
  installApp,
  killPid,
  log,
  note,
  pidAlive,
  processes,
  ps,
  psJson,
  removeAppFirewallRules,
  rpc,
  sleep,
  step,
  SYSTEM32,
  WORK,
  waitFor,
} from './lib.mjs';

const CURL = path.join(SYSTEM32, 'curl.exe');
const userData = 'C:\\Данные Блоков\\vpn профиль';
const GROUP = 'FKB-VPN-KillSwitch';
const SERVER_PORT = 18443;
const TARGET_PORT = 18099;
const UUID = randomUUID();
const MARKER = 'FKB-E2E-' + randomBytes(6).toString('hex');
const URL4 = 'http://203.0.113.10:8080/e2e';
const URL6 = 'http://[2001:db8::10]:8080/e2e';
const INTERNET = 'https://example.com/';

// ---- stand-ins ----------------------------------------------------------------------------------------------------
let targetHits = 0;
const target = createServer((request, response) => {
  targetHits++;
  response.writeHead(200, { 'content-type': 'text/plain' });
  response.end(MARKER);
});

let serverProcess = null;
let serverLog;
function startServer(singBoxDir) {
  const dir = path.join(WORK, 'server');
  mkdirSync(dir, { recursive: true });
  log(`copying ${singBoxDir} -> ${dir}`);
  cpSync(singBoxDir, dir, { recursive: true });
  log('copied');
  serverLog = path.join(ARTIFACTS, 'vless-server-singbox.log');
  const config = {
    log: { level: 'debug', timestamp: true, output: serverLog },
    inbounds: [{ type: 'vless', tag: 'in', listen: '127.0.0.1', listen_port: SERVER_PORT, users: [{ uuid: UUID }] }],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: {
      rules: [
        {
          ip_cidr: ['203.0.113.10/32', '2001:db8::10/128'],
          action: 'route-options',
          override_address: '127.0.0.1',
          override_port: TARGET_PORT,
        },
      ],
      final: 'direct',
    },
  };
  const file = path.join(dir, 'server.json');
  writeFileSync(file, JSON.stringify(config, null, 2));
  const exe = path.join(dir, 'sing-box.exe');
  const check = exec(exe, ['check', '-c', file]);
  assert(check.code === 0, 'server config check failed: ' + (check.err || check.out).replace(UUID, '<uuid>'));
  serverProcess = spawn(exe, ['run', '-c', file], { cwd: dir, stdio: 'ignore', windowsHide: true });
  serverProcess.once('error', (error) => log(`vless server: ${error}`));
  serverProcess.once('exit', (code) => {
    log(`vless server exited with code ${code}`);
    serverProcess = null;
  });
  log(`vless server started, pid ${serverProcess.pid}`);
}
async function stopServer() {
  if (serverProcess) {
    killPid(serverProcess.pid, { tree: true });
    await waitFor('the vless server to stop', () => serverProcess === null, { timeout: 10_000 }).catch(() => undefined);
    serverProcess = null;
  }
}
const serverUp = () =>
  ps(
    `(Test-NetConnection -ComputerName 127.0.0.1 -Port ${SERVER_PORT} -WarningAction SilentlyContinue).TcpTestSucceeded`,
    { allowFail: true },
  ).out === 'True';

// ---- programs ---------------------------------------------------------------------------------------------------------
const SANDBOX_A = path.join(WORK, 'sandbox', 'fkb-sandbox-curl.exe');
const SANDBOX_B = 'C:\\Песочница тест\\программа-curl.exe';
const DIRECT = path.join(WORK, 'direct', 'direct-curl.exe');
function makePrograms() {
  for (const file of [SANDBOX_A, SANDBOX_B, DIRECT]) {
    mkdirSync(path.dirname(file), { recursive: true });
    copyFileSync(CURL, file);
  }
}
const sandboxed = (exe, url, extra) => curl(exe, url, { maxTime: 12, ...extra });
const through = (exe, url) => {
  const r = sandboxed(exe, url);
  return r.ok && r.body.includes(MARKER);
};

const appSingBox = () =>
  processes('sing-box.exe').filter(
    (p) => p.ExecutablePath && p.ExecutablePath.toLowerCase().startsWith(APP_HOME.toLowerCase()),
  );
const vpnState = () => rpc('vpn.getState');
const waitPhase = (phases, timeout = 60_000) =>
  waitFor(
    `vpn phase ${phases.join('/')}`,
    async () => {
      const s = await vpnState();
      return phases.includes(s.phase) ? s : null;
    },
    { timeout, interval: 700 },
  );
const ksRules = () => appFirewallRules().filter((r) => r.Group === GROUP);

// DNS: the DNS Client log says which servers a name was sent to; physical servers are those of the non-tunnel adapters.
let physicalDns = [];
function dnsServers() {
  return (
    psJson(
      `$r = @(Get-DnsClientServerAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike '*fkb*' -and $_.ServerAddresses.Count } | ForEach-Object { $_.ServerAddresses }); ConvertTo-Json -InputObject $r -Compress`,
    ) ?? []
  );
}
function lookupAndInspect(exe, label) {
  const name = `fkbleak${randomBytes(5).toString('hex')}.example.com`;
  const began = new Date(Date.now() - 1000).toISOString();
  curl(exe, `http://${name}/`, { maxTime: 8 });
  const events = psJson(
    `$r = @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-DNS-Client/Operational'; StartTime = [datetime]::Parse($env:FKB_FROM).ToLocalTime() } -ErrorAction SilentlyContinue | Where-Object { $_.Message -like "*$env:FKB_NAME*" } | ForEach-Object { [pscustomobject]@{ id = $_.Id; text = $_.Message } }); ConvertTo-Json -InputObject $r -Compress`,
    { env: { FKB_NAME: name, FKB_FROM: began }, allowFail: true },
  );
  const list = events ?? [];
  writeFileSync(path.join(ARTIFACTS, `dns-${label}.json`), JSON.stringify({ name, events: list }, null, 2));
  const text = list.map((e) => e.text).join('\n');
  const seen = [...new Set(text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])];
  const leaked = seen.filter((ip) => physicalDns.includes(ip));
  return {
    events: list.length,
    servers: seen,
    leaked,
    verdict: !list.length ? 'unknown' : leaked.length ? 'leak' : 'clean',
  };
}

let app;
let appExe;
const newApp = () =>
  new App(appExe, userData, {
    FKB_E2E_VPN_TIMING: JSON.stringify({ probeIntervalMs: 3000, probeFailures: 2, backoffMs: [1000, 2000] }),
  });

try {
  appExe = installApp();
  makePrograms();
  const singBoxDir = path.join(APP_HOME, 'resources', 'vpn', 'sing-box');
  assert(existsSync(path.join(singBoxDir, 'sing-box.exe')), 'the build has no sing-box engine');
  await new Promise((resolve) => target.listen(TARGET_PORT, '127.0.0.1', resolve));
  dumpFirewall('vpn-before');
  physicalDns = dnsServers();
  ps('wevtutil.exe sl Microsoft-Windows-DNS-Client/Operational /e:true', { allowFail: true });
  note('physical DNS servers', physicalDns.join(', ') || 'none');
  note(
    'IPv6 on the runner',
    ps(
      '(Get-NetIPAddress -AddressFamily IPv6 -ErrorAction SilentlyContinue | Where-Object { $_.PrefixOrigin -ne "WellKnown" } | Select-Object -ExpandProperty IPAddress) -join ", "',
      { allowFail: true },
    ).out || 'none',
  );

  await step('the local VLESS server and its target are up', async () => {
    startServer(singBoxDir);
    await waitFor('the server port', serverUp, { timeout: 20_000 });
    const direct = curl(DIRECT, URL4, { maxTime: 6 });
    assert(!direct.ok, 'the test address answers without the tunnel; the scenarios would prove nothing');
  });

  app = newApp();
  await step('start the app, import the VLESS profile, enable the experimental mode', async () => {
    await app.start({ manualInit: true });
    let s = await vpnState();
    assert(s.supported, 'VPN is not supported');
    assert(s.engineInstalled, 'the sing-box engine is not installed');
    const link = `vless://${UUID}@127.0.0.1:${SERVER_PORT}?security=none&type=tcp&encryption=none#e2e`;
    let r = await rpc('vpn.setExperimental', { args: [true] });
    assert(r.ok, 'setExperimental: ' + r.message);
    r = await rpc('vpn.importProfile', { args: [link] });
    assert(r.ok, 'importProfile: ' + r.message);
    s = await vpnState();
    assert(s.profiles.length === 1 && s.settings.activeProfileId, 'the profile was not stored');
  });

  await step(
    'Sandbox: two programs (one in a Cyrillic folder) are added, the kill switch blocks them before the VPN is up',
    async () => {
      for (const exe of [SANDBOX_A, SANDBOX_B]) {
        const r = await rpc('vpn.addApp', { args: ['selected', exe] });
        assert(r.ok, `addApp ${exe}: ${r.message}`);
      }
      const s = await waitPhase(['blocked']);
      assert(s.killSwitchActive, 'killSwitchActive is false');
      const rules = ksRules();
      assert(rules.length === 4, `expected 4 kill switch rules, found ${rules.length}`);
      assert(
        rules.every((r) => r.Enabled === 'True' && r.Action === 'Block' && r.Direction === 'Outbound'),
        'rules are not enabled outbound blocks',
      );
      dumpFirewall('vpn-blocked');
      for (const exe of [SANDBOX_A, SANDBOX_B])
        assert(!sandboxed(exe, INTERNET).ok, `${exe} still reaches the internet`);
      assert(curl(DIRECT, INTERNET, { maxTime: 15 }).ok, 'a program outside Sandbox lost the internet');
    },
  );

  await step('connect: the tunnel comes up', async () => {
    const r = await rpc('vpn.connect');
    assert(r.ok, 'connect: ' + (r.message ?? ''));
    const s = await waitPhase(['on', 'error', 'blocked'], 90_000);
    assert(s.phase === 'on', `phase ${s.phase}: ${s.detail}; ${s.log.slice(-8).join(' | ')}`);
    assert(appSingBox().length === 1, `sing-box processes of the app: ${appSingBox().length}`);
    const adapter = ps('(Get-NetAdapter -Name fkb-vpn -ErrorAction SilentlyContinue).Status', { allowFail: true }).out;
    assert(/Up/i.test(adapter), `TUN adapter state: "${adapter}"`);
    note('TUN adapter', adapter);
  });

  let sandboxPid;
  await step(
    'IPv4: Sandbox programs reach the server through the tunnel; a program outside Sandbox does not',
    async () => {
      for (const exe of [SANDBOX_A, SANDBOX_B]) {
        const before = targetHits;
        assert(through(exe, URL4), `${exe} did not get the page through the tunnel`);
        assert(targetHits > before, 'the server did not see the connection');
      }
      const hits = targetHits;
      const direct = curl(DIRECT, URL4, { maxTime: 8 });
      assert(!direct.ok && !direct.body.includes(MARKER), 'a program outside Sandbox got the tunnel-only page');
      assert(targetHits === hits, 'the server saw a connection from the program outside Sandbox');
      assert(
        curl(DIRECT, INTERNET, { maxTime: 15 }).ok,
        'the program outside Sandbox has no internet while the tunnel is up',
      );
      assert(sandboxed(SANDBOX_A, INTERNET).ok, 'a Sandbox program cannot open a real HTTPS site through the tunnel');
      sandboxPid = appSingBox()[0]?.ProcessId;
    },
  );

  await step('IPv6: the same through the tunnel', async () => {
    const before = targetHits;
    assert(through(SANDBOX_A, URL6), 'the Sandbox program did not get the IPv6 page through the tunnel');
    assert(targetHits > before, 'the server did not see the IPv6 connection');
    const direct = curl(DIRECT, URL6, { maxTime: 8 });
    assert(!direct.ok && !direct.body.includes(MARKER), 'a program outside Sandbox got the IPv6 page');
  });

  await step('the server log shows the tunnelled connections', () => {
    const text = readFileSync(serverLog, 'utf8');
    assert(/203\.0\.113\.10/.test(text), 'no IPv4 test address in the server log');
    assert(/2001:db8::10/.test(text), 'no IPv6 test address in the server log');
  });

  await step('DNS of a Sandbox program does not leave through the physical adapter while the tunnel is up', () => {
    const r = lookupAndInspect(SANDBOX_A, 'connected');
    note('DNS while connected', `${r.verdict}; ${r.events} events; servers ${r.servers.join(', ') || '-'}`);
    assert(r.verdict !== 'leak', `the name was sent to a physical DNS server: ${r.leaked.join(', ')}`);
  });

  // ---- the tunnel breaks ----------------------------------------------------------------------------------------------
  await step(
    'outage: the server stops and the VPN engine is killed; Sandbox programs lose the internet, others keep it',
    async () => {
      await stopServer();
      const engine = appSingBox();
      assert(engine.length === 1, 'no app sing-box to kill');
      killPid(engine[0].ProcessId);
      await sleep(1500);
      for (const exe of [SANDBOX_A, SANDBOX_B]) {
        assert(!sandboxed(exe, INTERNET).ok, `${exe}: internet during the outage (IPv4 name)`);
        assert(!sandboxed(exe, 'https://1.1.1.1/').ok, `${exe}: internet during the outage (IPv4 literal)`);
        assert(
          !sandboxed(exe, 'https://[2606:4700:4700::1111]/').ok,
          `${exe}: internet during the outage (IPv6 literal)`,
        );
        assert(!through(exe, URL4) && !through(exe, URL6), `${exe}: got the tunnel page without a server`);
      }
      assert(
        curl(DIRECT, INTERNET, { maxTime: 20 }).ok,
        'a program outside Sandbox lost the internet during the outage',
      );
      assert(ksRules().length === 4, 'the kill switch rules changed during the outage');
      const s = await vpnState();
      assert(s.killSwitchActive, 'killSwitchActive false during the outage');
      return `phase ${s.phase}`;
    },
  );

  await step('DNS during the outage (measurement)', () => {
    const r = lookupAndInspect(SANDBOX_A, 'outage');
    note(
      'DNS during the outage',
      `${r.verdict}; ${r.events} events; servers ${r.servers.join(', ') || '-'}; leaked to ${r.leaked.join(', ') || '-'}`,
    );
  });

  await step('watchdog: the server returns and the VPN reconnects by itself', async () => {
    startServer(singBoxDir);
    await waitFor('the server port', serverUp, { timeout: 20_000 });
    await waitFor('a Sandbox program through the restored tunnel', () => through(SANDBOX_A, URL4), {
      timeout: 90_000,
      interval: 2000,
    });
    const s = await waitPhase(['on'], 30_000);
    const engine = appSingBox();
    assert(engine.length === 1, `sing-box processes: ${engine.length}`);
    assert(engine[0].ProcessId !== sandboxPid, 'the engine is the one killed earlier');
    assert(through(SANDBOX_B, URL6), 'IPv6 does not work after the reconnect');
    return `reconnected, engine ${engine[0].ProcessId}; ${s.detail}`;
  });

  // ---- the app dies, the rules stay ---------------------------------------------------------------------------------
  let orphan;
  await step('the app is killed: the rules stay, the tunnel engine becomes an orphan', async () => {
    orphan = appSingBox()[0];
    assert(orphan, 'no engine');
    const rules = ksRules().length;
    app.crash();
    await app.waitGone();
    assert(ksRules().length === rules && rules === 4, `rules after the kill: ${ksRules().length}`);
    assert(pidAlive(orphan.ProcessId), 'the engine died with the app');
    app.saveLogs('vpn-after-crash');
  });

  await step('the orphan engine is killed too: Sandbox programs stay blocked, others do not', async () => {
    killPid(orphan.ProcessId);
    await sleep(1500);
    for (const exe of [SANDBOX_A, SANDBOX_B])
      assert(!sandboxed(exe, INTERNET).ok, `${exe} reaches the internet with no app and no tunnel`);
    assert(!sandboxed(SANDBOX_A, 'https://[2606:4700:4700::1111]/').ok, 'IPv6 leaks with no app and no tunnel');
    assert(curl(DIRECT, INTERNET, { maxTime: 15 }).ok, 'a program outside Sandbox lost the internet');
    assert(ksRules().length === 4, 'rules disappeared');
  });

  await step('the app starts again: it reports the held block and keeps the rules', async () => {
    app = newApp();
    await app.start({ manualInit: true });
    const s = await waitPhase(['blocked'], 30_000);
    assert(s.killSwitchActive, 'killSwitchActive is false after the restart');
    assert(ksRules().length === 4, 'rules were changed by the start');
    assert(!sandboxed(SANDBOX_A, INTERNET).ok, 'the Sandbox program reaches the internet after the restart');
  });

  await step(
    'connect again; then kill the app with the tunnel up and start it: the old engine is replaced',
    async () => {
      const r = await rpc('vpn.connect');
      assert(r.ok, 'connect: ' + (r.message ?? ''));
      await waitPhase(['on'], 90_000);
      await waitFor('the tunnel', () => through(SANDBOX_A, URL4), { timeout: 60_000, interval: 2000 });
      const old = appSingBox()[0];
      app.crash();
      await app.waitGone();
      assert(pidAlive(old.ProcessId), 'the engine died with the app');
      app = newApp();
      await app.start({ manualInit: true });
      await waitPhase(['blocked'], 30_000);
      const c = await rpc('vpn.connect');
      assert(c.ok, 'connect after the crash: ' + (c.message ?? ''));
      await waitPhase(['on'], 90_000);
      await waitFor('the old engine to be removed', () => !pidAlive(old.ProcessId), { timeout: 10_000 });
      const engines = appSingBox();
      assert(engines.length === 1, `engines: ${engines.length}`);
      await waitFor('the tunnel', () => through(SANDBOX_A, URL4), { timeout: 60_000, interval: 2000 });
    },
  );

  await step('orderly exit keeps the rules (closing the app is not a disconnect) and stops the engine', async () => {
    await app.quit();
    await waitFor('sing-box to stop', () => appSingBox().length === 0, { timeout: 20_000 });
    assert(ksRules().length === 4, `rules after the exit: ${ksRules().length}`);
    assert(!sandboxed(SANDBOX_A, INTERNET).ok, 'the Sandbox program reaches the internet after the exit');
    assert(curl(DIRECT, INTERNET, { maxTime: 15 }).ok, 'a program outside Sandbox lost the internet');
  });

  await step('an explicit unblock removes the rules; nothing of the app is left in the firewall', async () => {
    app = newApp();
    await app.start({ manualInit: true });
    await waitPhase(['blocked'], 30_000);
    const r = await rpc('vpn.disconnect', { args: [true] });
    assert(r.ok, 'disconnect(unblock): ' + (r.message ?? ''));
    await waitPhase(['off'], 30_000);
    const left = dumpFirewall('vpn-after');
    assert(left.length === 0, `firewall rules left: ${left.map((x) => x.Name).join(', ')}`);
    for (const exe of [SANDBOX_A, SANDBOX_B])
      assert(sandboxed(exe, INTERNET).ok, `${exe} has no internet after the unblock`);
    const s = await vpnState();
    assert(!s.killSwitchActive, 'killSwitchActive is still true');
    assert(appSingBox().length === 0, 'sing-box still runs');
  });
} catch (error) {
  log(`fatal: ${error instanceof Error ? error.stack : error}`);
  await step('no fatal error', () => {
    throw error;
  });
} finally {
  try {
    app?.saveLogs('vpn');
    const state = app ? await rpc('vpn.getState').catch(() => null) : null;
    if (state) writeFileSync(path.join(ARTIFACTS, 'vpn-app-log-tail.txt'), state.log.join('\n'));
    if (app?.pid && pidAlive(app.pid)) killPid(app.pid, { tree: true });
    for (const p of appSingBox()) killPid(p.ProcessId);
    await stopServer();
    const stray = appFirewallRules();
    if (stray.length) {
      dumpFirewall('vpn-cleanup');
      removeAppFirewallRules();
    }
    ps('wevtutil.exe sl Microsoft-Windows-DNS-Client/Operational /e:false', { allowFail: true });
  } catch (error) {
    log(`cleanup: ${error}`);
  }
  target.close();
  finish();
}
