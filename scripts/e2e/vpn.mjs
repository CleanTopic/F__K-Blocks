// Windows end-to-end scenarios of the VPN, Sandbox and the kill switch. Run by .github/workflows/windows-e2e.yml.
//
// A local VLESS server (the same sing-box binary, run as a separate process) stands in for the VPN provider. Its route
// rule sends two addresses of the documentation ranges (203.0.113.10 and 2001:db8::10, never reachable on the real
// internet) to a small HTTP server on 127.0.0.1. So a program can fetch that page only through the tunnel; a program
// outside Sandbox gets no answer, and a request that returns the page proves which path it took.
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  App,
  APP_HOME,
  ARTIFACTS,
  assert,
  appFirewallRules,
  copyDir,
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
  spawnUnattached,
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
// Checking a certificate's revocation needs a DNS lookup, which fails during an outage whatever the firewall says.
const NO_REVOKE = ['--ssl-no-revoke'];
const LITERAL4 = 'https://1.1.1.1/';
const LITERAL6 = 'https://[2606:4700:4700::1111]/';
// These addresses answer with a redirect or an error page: reaching them at all is what is being measured.
const reached = (r) => r.code === 0 && r.http > 0;

// ---- stand-ins ----------------------------------------------------------------------------------------------------
const HITS_FILE = path.join(WORK, 'target-hits.txt');
let targetProcess = null;
const targetHits = () => {
  try {
    return readFileSync(HITS_FILE, 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
};
function startTarget() {
  targetProcess = spawn(
    process.execPath,
    [path.join(import.meta.dirname, 'target-server.mjs'), String(TARGET_PORT), MARKER, HITS_FILE],
    {
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  targetProcess.once('error', (error) => log(`target server: ${error}`));
}

let serverProcess = null;
let serverLog;
function startServer(singBoxDir) {
  const dir = path.join(WORK, 'server');
  mkdirSync(dir, { recursive: true });
  copyDir(singBoxDir, dir);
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
// Denied the network through the VPN rules, but saved with different folder casing than the file on disk.
const DENIED = path.join(WORK, 'denied', 'denied-curl.exe');
function makePrograms() {
  for (const file of [SANDBOX_A, SANDBOX_B, DIRECT, DENIED]) {
    mkdirSync(path.dirname(file), { recursive: true });
    copyFileSync(CURL, file);
  }
}
const sandboxed = (exe, url, extra) => curl(exe, url, { maxTime: 12, ...extra });
const through = (exe, url) => {
  const r = sandboxed(exe, url);
  if (!r.ok || !r.body.includes(MARKER))
    log(`  ${path.basename(exe)} ${url}: http ${r.http}, curl ${r.code}, ${r.err.slice(0, 160)}`);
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
// Two blocks per program (IPv4 and IPv6), and with strict DNS (the default) four more: UDP and TCP, both families.
const PROGRAM_RULES = 4;
const STRICT_RULES = PROGRAM_RULES + 4;
/** The DNS rules of the group with the ports and program they are limited to. */
const dnsRules = () =>
  psJson(
    `$r = @(Get-NetFirewallRule -PolicyStore ActiveStore -Group '${GROUP}' -ErrorAction SilentlyContinue | ForEach-Object { $port = $_ | Get-NetFirewallPortFilter; $app = $_ | Get-NetFirewallApplicationFilter; [pscustomobject]@{ name = $_.Name; protocol = [string]$port.Protocol; remotePort = (@($port.RemotePort) -join ','); program = [string]$app.Program } } | Where-Object { $_.remotePort -ne 'Any' }); ConvertTo-Json -InputObject $r -Compress`,
  ) ?? [];
function assertStrictRules() {
  const count = ksRules().length;
  assert(count === STRICT_RULES, `expected ${STRICT_RULES} kill switch rules, found ${count}`);
  const dns = dnsRules();
  assert(
    dns.length === 4 &&
      dns.every((r) => r.remotePort === '53,853' && r.program === 'Any') &&
      ['UDP', 'TCP'].every((proto) => dns.filter((r) => r.protocol === proto).length === 2),
    `the DNS rules: ${JSON.stringify(dns)}`,
  );
}

async function assertIdleRules() {
  const count = ksRules().length;
  assert(count === PROGRAM_RULES, `expected ${PROGRAM_RULES} program blocks, found ${count}`);
  assert(dnsRules().length === 0, 'machine-wide DNS blocks remain without a VPN session');
  for (const exe of [SANDBOX_A, SANDBOX_B])
    assert(!reached(sandboxed(exe, LITERAL4, { extra: NO_REVOKE })), `${exe} reaches an address outside the tunnel`);
  await waitFor(
    'outside program to resolve and reach a site by name',
    () => curl(DIRECT, INTERNET, { maxTime: 10 }).ok,
    {
      timeout: 60_000,
      interval: 2000,
    },
  );
}

// DNS: the DNS Client log says which servers a name was sent to; physical servers are those of the non-tunnel adapters.
function dnsServers() {
  return (
    psJson(
      `$r = @(Get-DnsClientServerAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike '*fkb*' -and $_.ServerAddresses.Count } | ForEach-Object { $_.ServerAddresses }); ConvertTo-Json -InputObject $r -Compress`,
    ) ?? []
  );
}
const PKTMON = path.join(SYSTEM32, 'pktmon.exe');
/**
 * One lookup of a fresh name by `exe`, observed twice: pktmon on the network adapters (what really leaves the
 * machine; the capture is kept in the artifact) and the DNS Client log (which servers Windows asked).
 */
function lookupAndInspect(exe, label) {
  const name = `fkbleak${randomBytes(5).toString('hex')}.example.com`;
  const labelText = name.split('.')[0];
  const etl = path.join(ARTIFACTS, `dns-${label}.etl`);
  const txt = path.join(ARTIFACTS, `dns-${label}.txt`);
  const began = new Date(Date.now() - 1000).toISOString();
  exec(PKTMON, ['stop']);
  exec(PKTMON, ['filter', 'remove']);
  const filter = exec(PKTMON, ['filter', 'add', 'dns', '-p', '53']);
  const started = exec(PKTMON, ['start', '--capture', '--comp', 'nics', '--pkt-size', '0', '--file-name', etl]);
  log(`pktmon filter ${filter.code}, start ${started.code}: ${(started.out || started.err).slice(0, 160)}`);
  curl(exe, `http://${name}/`, { maxTime: 8 });
  exec(PKTMON, ['stop']);
  let capture = 'unknown';
  let viaTunnel = 0;
  const physical = [];
  let packets = 0;
  try {
    const converted = exec(PKTMON, ['etl2txt', etl, '--out', txt]);
    log(`pktmon etl2txt ${converted.code}: ${(converted.out || converted.err).slice(0, 160)}`);
    // Queries only (the destination port is DNS), by the source address they were sent from. The tunnel's own address
    // means the query went into the tunnel; any other source is a physical adapter: that is what leaves the machine.
    const lines = readFileSync(txt).toString('utf16le').split(/\r?\n/);
    for (const line of lines) {
      // "ip: a.b.c.d.port > ..." on the tunnel adapter, "<macs>, ethertype IPv4 (0x0800), length N: a.b.c.d.port > ..." on Ethernet
      const m = /(?:\bip6?: |, length \d+: )(\S+)\.(\d+) > (\S+)\.(\d+): (.*)$/.exec(line);
      if (!m || !['53', '853'].includes(m[4])) continue;
      packets++;
      const tunnel = m[1] === '172.19.0.1' || m[1].toLowerCase().startsWith('fdfe:dcba:9876:');
      if (m[5].includes(labelText) && tunnel) viaTunnel++;
      if (!tunnel) physical.push(`${m[1]} > ${m[3]}: ${m[5].slice(0, 90)}`);
    }
    capture = physical.some((q) => q.includes(labelText)) ? 'seen' : 'not-seen';
  } catch (error) {
    log(`pktmon capture unreadable: ${error}`);
  }
  const events =
    psJson(
      `$r = @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-DNS-Client/Operational'; StartTime = [datetime]::Parse($env:FKB_FROM).ToLocalTime() } -ErrorAction SilentlyContinue | Where-Object { $_.Message -like "*$env:FKB_NAME*" } | ForEach-Object { [pscustomobject]@{ id = $_.Id; text = $_.Message } }); ConvertTo-Json -InputObject $r -Compress`,
      { env: { FKB_NAME: name, FKB_FROM: began }, allowFail: true },
    ) ?? [];
  writeFileSync(path.join(ARTIFACTS, `dns-${label}.json`), JSON.stringify({ name, events }, null, 2));
  const seen = [
    ...new Set(
      events
        .map((e) => e.text)
        .join('\n')
        .match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [],
    ),
  ];
  return { name, capture, viaTunnel, physical, packets, events: events.length, asked: seen };
}

/** A sing-box of the app's own folder, running on its own, and the pid file the app keeps for its engine. */
function makeSingBoxOrphan() {
  const dir = path.join(WORK, 'orphan');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'orphan.json');
  writeFileSync(
    file,
    JSON.stringify({
      log: { level: 'warn' },
      inbounds: [{ type: 'mixed', tag: 'm', listen: '127.0.0.1', listen_port: 18444 }],
      outbounds: [{ type: 'direct', tag: 'direct' }],
    }),
  );
  const exe = path.join(APP_HOME, 'resources', 'vpn', 'sing-box', 'sing-box.exe');
  const pid = spawnUnattached(exe, ['run', '-c', file], path.dirname(exe));
  const runDir = path.join(userData, 'vpn', 'run');
  mkdirSync(runDir, { recursive: true });
  writeFileSync(path.join(runDir, 'sing-box.pid'), `${pid}\n`);
  return pid;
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
  startTarget();
  await waitFor(
    'the target page',
    () => curl(DIRECT, `http://127.0.0.1:${TARGET_PORT}/`, { maxTime: 3 }).body === MARKER,
    { timeout: 20_000, interval: 500 },
  );
  dumpFirewall('vpn-before');
  const physicalDns = dnsServers();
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
      await assertIdleRules();
      assert(
        rules.every((r) => r.Enabled === 'True' && r.Action === 'Block' && r.Direction === 'Outbound'),
        'rules are not enabled outbound blocks',
      );
      dumpFirewall('vpn-blocked');
      for (const exe of [SANDBOX_A, SANDBOX_B])
        assert(!sandboxed(exe, INTERNET).ok, `${exe} still reaches the internet`);
    },
  );

  await step('the installed-programs scan (the Sandbox picker) finds programs', async () => {
    const scan = await rpc('apps.scan');
    assert(scan.count > 0, 'the scan found no programs');
    note('installed programs found', `${scan.count}, e.g. ${scan.sample[0]}`);
  });

  await step(
    'a program denied the network with other path casing: reaches the internet until it is listed',
    async () => {
      assert(
        reached(curl(DENIED, LITERAL4, { maxTime: 15, extra: NO_REVOKE })),
        'the control program has no internet before it is denied',
      );
      const r = await rpc('vpn.addApp', { args: ['blocked', DENIED.toUpperCase()] });
      assert(r.ok, `addApp blocked: ${r.message}`);
      const s = await vpnState();
      assert(s.settings.blockedApps.length === 1, 'the denied program was not stored');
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
    assertStrictRules();
  });

  await step('disconnect restores DNS for other programs, reconnect reinstates strict DNS', async () => {
    const stopped = await rpc('vpn.disconnect', { args: [false] });
    assert(stopped.ok, 'disconnect: ' + (stopped.message ?? ''));
    const idle = await waitPhase(['blocked']);
    assert(idle.killSwitchActive && idle.settings.strictDns, 'disconnect lost the protection settings');
    await assertIdleRules();
    const direct = lookupAndInspect(DIRECT, 'disconnected');
    assert(direct.capture === 'seen', `the control lookup for ${direct.name} did not leave the machine`);
    const started = await rpc('vpn.connect');
    assert(started.ok, 'reconnect: ' + (started.message ?? ''));
    await waitPhase(['on'], 90_000);
    assertStrictRules();
  });

  let sandboxPid;
  await step(
    'IPv4: Sandbox programs reach the server through the tunnel; a program outside Sandbox does not',
    async () => {
      for (const exe of [SANDBOX_A, SANDBOX_B]) {
        const before = targetHits();
        assert(through(exe, URL4), `${exe} did not get the page through the tunnel`);
        assert(targetHits() > before, 'the server did not see the connection');
      }
      const hits = targetHits();
      const direct = curl(DIRECT, URL4, { maxTime: 8 });
      assert(!direct.ok && !direct.body.includes(MARKER), 'a program outside Sandbox got the tunnel-only page');
      assert(targetHits() === hits, 'the server saw a connection from the program outside Sandbox');
      assert(
        curl(DIRECT, INTERNET, { maxTime: 15 }).ok,
        'the program outside Sandbox has no internet while the tunnel is up',
      );
      assert(sandboxed(SANDBOX_A, INTERNET).ok, 'a Sandbox program cannot open a real HTTPS site through the tunnel');
      sandboxPid = appSingBox()[0]?.ProcessId;
    },
  );

  await step('a denied program (path saved in another casing) gets no network, others keep it', () => {
    const denied = curl(DENIED, INTERNET, { maxTime: 8 });
    assert(!denied.ok, 'the denied program reached the internet although its path matches case-insensitively');
    assert(!reached(curl(DENIED, LITERAL4, { maxTime: 8, extra: NO_REVOKE })), 'the denied program reached an address');
    assert(curl(DIRECT, INTERNET, { maxTime: 15 }).ok, 'a program outside the list lost the internet');
  });

  await step('IPv6: the same through the tunnel', async () => {
    const before = targetHits();
    assert(through(SANDBOX_A, URL6), 'the Sandbox program did not get the IPv6 page through the tunnel');
    assert(targetHits() > before, 'the server did not see the IPv6 connection');
    const direct = curl(DIRECT, URL6, { maxTime: 8 });
    assert(!direct.ok && !direct.body.includes(MARKER), 'a program outside Sandbox got the IPv6 page');
  });

  await step('the server log shows the tunnelled connections', () => {
    const text = readFileSync(serverLog, 'utf8');
    assert(/203\.0\.113\.10/.test(text), 'no IPv4 test address in the server log');
    assert(/2001:db8::10/.test(text), 'no IPv6 test address in the server log');
  });

  await step('DNS of a Sandbox program while the tunnel is up (measurement)', () => {
    const r = lookupAndInspect(SANDBOX_A, 'connected');
    note('DNS while connected', `capture ${r.capture}; DNS Client asked ${r.asked.join(', ') || '-'}`);
    assert(
      !r.physical.length,
      `queries left from physical addresses while the tunnel is up: ${r.physical.slice(0, 3).join(' | ')}`,
    );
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
        assert(
          !reached(sandboxed(exe, LITERAL4, { extra: NO_REVOKE })),
          `${exe}: internet during the outage (IPv4 literal)`,
        );
        assert(
          !reached(sandboxed(exe, LITERAL6, { extra: NO_REVOKE })),
          `${exe}: internet during the outage (IPv6 literal)`,
        );
        assert(!through(exe, URL4) && !through(exe, URL6), `${exe}: got the tunnel page without a server`);
      }
      // Names of every program are resolved through the tunnel (see singbox-config.ts), so with the server gone a name
      // does not resolve for anyone; an address does, and that is what shows the other programs are not cut off.
      const literal = curl(DIRECT, LITERAL4, { maxTime: 20, extra: NO_REVOKE });
      assert(
        reached(literal),
        `a program outside Sandbox lost the internet (by address) during the outage: curl ${literal.code} ${literal.err.slice(0, 120)}`,
      );
      const byName = curl(DIRECT, INTERNET, { maxTime: 20 });
      note(
        'a program outside Sandbox by name during the outage',
        byName.ok ? 'works' : `fails (${byName.err.slice(0, 80)})`,
      );
      assert(ksRules().length === STRICT_RULES, 'the kill switch rules changed during the outage');
      const s = await vpnState();
      assert(s.killSwitchActive, 'killSwitchActive false during the outage');
      return `phase ${s.phase}`;
    },
  );

  await step(
    'strict DNS: during the outage no query for a name of a Sandbox program reaches the physical network',
    () => {
      const r = lookupAndInspect(SANDBOX_A, 'outage');
      note('DNS during the outage', `capture ${r.capture}; DNS Client asked ${r.asked.join(', ') || '-'}`);
      assert(r.capture === 'not-seen', `the name ${r.name} was seen on a physical adapter during the outage`);
      // Not only this name: no query of any program may leave from a physical address while the tunnel is down.
      assert(
        !r.physical.length,
        `queries left from physical addresses during the outage: ${r.physical.slice(0, 3).join(' | ')}`,
      );
      return `capture ${r.capture}; ${r.viaTunnel} queries for the name went to the tunnel adapter; ${r.packets} queries in all, none from a physical address`;
    },
  );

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
    // The DNS rules stay: queries leave from the tunnel's own address again, so names resolve through the tunnel.
    assert(ksRules().length === STRICT_RULES, `rules after the reconnect: ${ksRules().length}`);
    assert(sandboxed(SANDBOX_A, INTERNET).ok, 'a Sandbox program cannot resolve a name through the restored tunnel');
    assert(
      curl(DIRECT, INTERNET, { maxTime: 20 }).ok,
      'a program outside Sandbox cannot resolve a name after the reconnect',
    );
    return `reconnected, engine ${engine[0].ProcessId}; ${s.detail}`;
  });

  // ---- the app dies, the rules stay ---------------------------------------------------------------------------------
  await step('the app is killed: the rules stay; note whether the engine outlives the app', async () => {
    const engine = appSingBox()[0];
    assert(engine, 'no engine');
    app.crash();
    await app.waitGone();
    await sleep(3000);
    assert(ksRules().length === STRICT_RULES, `rules after the kill: ${ksRules().length}`);
    const survived = pidAlive(engine.ProcessId);
    note('engine after a crash of the app', survived ? 'it survived as an orphan' : 'it ended together with the app');
    if (survived) killPid(engine.ProcessId);
    app.saveLogs('vpn-after-crash');
  });

  await step('no app and no tunnel: Sandbox programs stay blocked, others do not', async () => {
    await sleep(1500);
    for (const exe of [SANDBOX_A, SANDBOX_B])
      assert(!sandboxed(exe, INTERNET).ok, `${exe} reaches the internet with no app and no tunnel`);
    assert(
      !reached(sandboxed(SANDBOX_A, LITERAL4, { extra: NO_REVOKE })),
      'a Sandbox program reaches an address with no app and no tunnel',
    );
    assert(
      reached(curl(DIRECT, LITERAL4, { maxTime: 15, extra: NO_REVOKE })),
      'a program outside Sandbox lost the internet (by address)',
    );
    assert(ksRules().length === STRICT_RULES, 'rules disappeared');
  });

  await step('strict DNS after an app crash keeps Sandbox queries off the physical network', async () => {
    const strict = lookupAndInspect(SANDBOX_A, 'blocked-strict');
    assert(strict.capture === 'not-seen', `the name ${strict.name} left the machine with no tunnel`);
    assert(
      !strict.physical.length,
      `queries left from physical addresses with no tunnel: ${strict.physical.slice(0, 3).join(' | ')}`,
    );
  });

  await step('the app starts again: it restores system DNS and keeps the program blocks', async () => {
    app = newApp();
    await app.start({ manualInit: true });
    const s = await waitPhase(['blocked'], 30_000);
    assert(s.killSwitchActive, 'killSwitchActive is false after the restart');
    await assertIdleRules();
    assert(!sandboxed(SANDBOX_A, INTERNET).ok, 'the Sandbox program reaches the internet after the restart');
  });

  await step('changing the strict DNS preference while disconnected leaves the resolver open', async () => {
    for (const enabled of [false, true]) {
      const result = await rpc('vpn.setStrictDns', { args: [enabled] });
      assert(result.ok, `setStrictDns(${enabled}): ${result.message ?? ''}`);
      assert((await vpnState()).settings.strictDns === enabled, 'strict DNS preference not saved');
      assert(ksRules().length === PROGRAM_RULES && dnsRules().length === 0, 'unexpected DNS blocks while idle');
    }
    const control = lookupAndInspect(DIRECT, 'idle-control');
    assert(control.capture === 'seen', `control: the capture did not see the name ${control.name} without strict DNS`);
  });

  await step(
    'connect again; the app is killed with an engine left behind; the next start replaces that engine',
    async () => {
      const r = await rpc('vpn.connect');
      assert(r.ok, 'connect: ' + (r.message ?? ''));
      await waitPhase(['on'], 90_000);
      await waitFor('the tunnel', () => through(SANDBOX_A, URL4), { timeout: 60_000, interval: 2000 });
      app.crash();
      await app.waitGone();
      await sleep(3000);
      for (const p of appSingBox()) killPid(p.ProcessId);
      // The engine did not outlive the app on its own (see above), so leave one behind by hand, named by the pid file
      // the way the app records it: the next start has to end it before it starts its own.
      const orphanPid = makeSingBoxOrphan();
      assert(pidAlive(orphanPid), 'the hand-made engine did not stay up');
      app = newApp();
      await app.start({ manualInit: true });
      await waitPhase(['blocked'], 30_000);
      await assertIdleRules();
      const c = await rpc('vpn.connect');
      assert(c.ok, 'connect after the crash: ' + (c.message ?? ''));
      await waitPhase(['on'], 90_000);
      assertStrictRules();
      assert(!pidAlive(orphanPid), `the old engine ${orphanPid} still runs`);
      assert(appSingBox().length === 1, `engines: ${appSingBox().length}`);
      await waitFor('the tunnel', () => through(SANDBOX_A, URL4), { timeout: 60_000, interval: 2000 });
      return `engine ${orphanPid} replaced`;
    },
  );

  await step('orderly exit stops the engine, releases system DNS and keeps program blocks', async () => {
    await app.quit();
    await waitFor('sing-box to stop', () => appSingBox().length === 0, { timeout: 20_000 });
    await assertIdleRules();
    assert(!sandboxed(SANDBOX_A, INTERNET).ok, 'the Sandbox program reaches the internet after the exit');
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
    assert(dnsRules().length === 0, 'DNS rules left after the unblock');
    // The DNS Client needs a moment to drop the servers of the tunnel that is gone; how long is recorded.
    const unblockedAt = Date.now();
    for (const exe of [SANDBOX_A, SANDBOX_B])
      await waitFor(`${exe} to resolve names after the unblock`, () => sandboxed(exe, INTERNET).ok, {
        timeout: 60_000,
        interval: 2000,
      });
    note('names resolve after the unblock', `${Math.round((Date.now() - unblockedAt) / 1000)} s`);
    assert(
      curl(DIRECT, INTERNET, { maxTime: 20 }).ok,
      'a program outside Sandbox cannot resolve a name after the unblock',
    );
    // DNS works directly again: the query goes out on the physical adapter.
    const direct = lookupAndInspect(SANDBOX_A, 'after-unblock');
    assert(direct.capture === 'seen', `after the unblock the name ${direct.name} did not go out directly`);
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
  if (targetProcess) killPid(targetProcess.pid);
  finish();
}
