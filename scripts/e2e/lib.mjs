// Shared helpers of the Windows end-to-end scenarios (.github/workflows/windows-e2e.yml). Plain Node, no dependencies.
// Everything here assumes a Windows runner with administrator rights; nothing is installed or changed outside the
// folders named below, and the scenarios clean up after themselves.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export { sleep };

export const WORK = process.env.FKB_E2E_WORK || 'C:\\fkb e2e';
export const ARTIFACTS = path.resolve(process.env.FKB_E2E_ARTIFACTS || 'e2e-artifacts');
// Cyrillic and a space on purpose: the installed copy and its data live in such folders on real machines.
export const APP_HOME = 'C:\\Тест Блоки\\F__K Blocks';
export const SYSTEM32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const POWERSHELL = path.join(SYSTEM32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

mkdirSync(ARTIFACTS, { recursive: true });
mkdirSync(WORK, { recursive: true });
// Named after the entry script (zapret.mjs -> zapret).
const NAME = path.basename(process.argv[1] ?? 'e2e', '.mjs');
const logFile = path.join(ARTIFACTS, `${NAME}.log`);

export function log(message) {
  const line = `[${new Date().toISOString().slice(11, 23)}] ${message}`;
  console.log(line);
  appendFileSync(logFile, line + '\n');
}

// ---- results ---------------------------------------------------------------------------------------------------

const results = [];
/** Runs one named check. A failure is recorded and the run goes on, so one broken scenario hides no other. */
export async function step(name, fn) {
  const began = Date.now();
  log(`--- ${name}`);
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - began, detail: detail ?? '' });
    log(`PASS ${name}${detail ? ': ' + detail : ''}`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({ name, ok: false, ms: Date.now() - began, detail: message });
    log(`FAIL ${name}: ${message}`);
    return false;
  }
}
/** A check that only informs (a known limitation, a measurement): recorded, never fails the run. */
export function note(name, detail) {
  results.push({ name, ok: true, info: true, ms: 0, detail });
  log(`INFO ${name}: ${detail}`);
}
export function finish() {
  const failed = results.filter((r) => !r.ok);
  writeFileSync(path.join(ARTIFACTS, `${NAME}-results.json`), JSON.stringify(results, null, 2));
  const summary = results.map((r) => `${r.ok ? (r.info ? 'INFO' : 'PASS') : 'FAIL'}  ${r.name}`).join('\n');
  log(`\n===== SUMMARY =====\n${summary}\n${failed.length} failed of ${results.length}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### ${NAME}\n\n| | step | detail |\n|---|---|---|\n` +
        results
          .map(
            (r) =>
              `| ${r.ok ? (r.info ? 'ℹ️' : '✅') : '❌'} | ${r.name} | ${String(r.detail).replace(/[|\n]/g, ' ').slice(0, 300)} |`,
          )
          .join('\n') +
        '\n\n',
    );
  process.exit(failed.length ? 1 : 0);
}
export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export async function waitFor(what, check, { timeout = 30_000, interval = 500 } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline)
      throw new Error(
        `timed out after ${timeout} ms waiting for ${what}${last instanceof Error ? ': ' + last.message : ''}`,
      );
    await sleep(interval);
  }
}

// Whatever escapes a step is logged before the process dies, so a crash never leaves an empty log.
for (const event of ['uncaughtException', 'unhandledRejection'])
  process.on(event, (error) => {
    log(`${event}: ${error instanceof Error ? error.stack : error}`);
    process.exit(1);
  });

process.on('exit', (code) => appendFileSync(logFile, `[exit] code ${code}\n`));

// ---- PowerShell and processes ---------------------------------------------------------------------------------

function cleanEnv(extra) {
  const env = { ...process.env, ...extra };
  // PowerShell 7 (the workflow shell) leaves a module path that breaks the NetSecurity module of Windows PowerShell 5.1.
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
  return env;
}

export function ps(script, { timeout = 90_000, env, allowFail = false } = {}) {
  const full =
    '$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"; [Console]::OutputEncoding = [Text.Encoding]::UTF8\n' +
    script;
  const result = spawnSync(
    POWERSHELL,
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      Buffer.from(full, 'utf16le').toString('base64'),
    ],
    { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: cleanEnv(env) },
  );
  if (!allowFail && result.status !== 0)
    throw new Error(
      `powershell failed (${result.status ?? result.signal}): ${(result.stderr || result.stdout).trim().slice(0, 600)}`,
    );
  return { code: result.status, out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim() };
}
export const psJson = (script, options) => {
  const { out } = ps(script, options);
  return out ? JSON.parse(out) : null;
};

export function exec(file, args, { timeout = 60_000, env, input } = {}) {
  const r = spawnSync(file, args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    env: cleanEnv(env),
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim(), signal: r.signal };
}

/** Processes by image name, with their full path and parent. */
export function processes(...names) {
  const filter = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(',');
  return (
    psJson(
      `$r = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -in @(${filter}) } | Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine); ConvertTo-Json -InputObject $r -Compress`,
    ) ?? []
  );
}
export const pidAlive = (pid) =>
  psJson(
    `$r = @(Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue | Select-Object Id); ConvertTo-Json -InputObject $r -Compress`,
  ).length > 0;
/**
 * Starts a program that this script holds no handle to. A child started with spawn() stays in the process table
 * (and in Get-Process) after it is killed for as long as this process keeps its handle, which made every hand-made
 * orphan look alive.
 */
export function spawnUnattached(file, args, cwd) {
  const quote = (a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  const line = args.map(quote).join(' ');
  const pid = psJson(
    '$p = Start-Process -FilePath $env:FKB_FILE -ArgumentList $env:FKB_ARGS -WorkingDirectory $env:FKB_CWD -WindowStyle Hidden -PassThru; ' +
      'ConvertTo-Json -InputObject @{ pid = [int]$p.Id } -Compress',
    { env: { FKB_FILE: file, FKB_ARGS: line, FKB_CWD: cwd } },
  ).pid;
  log(`started ${path.basename(file)} unattached, pid ${pid}`);
  return pid;
}
export function killPid(pid, { tree = false } = {}) {
  exec(path.join(SYSTEM32, 'taskkill.exe'), ['/PID', String(pid), '/F', ...(tree ? ['/T'] : [])]);
}
/** Handles and threads of a process (leak checks). */
export function usage(pid) {
  return psJson(
    `$p = Get-Process -Id ${Number(pid)}; [pscustomobject]@{ handles = $p.HandleCount; threads = $p.Threads.Count; ws = [int]($p.WorkingSet64/1MB) } | ConvertTo-Json -Compress`,
  );
}

// ---- firewall ----------------------------------------------------------------------------------------------------

const RULE_FILTER = `($_.Name -like 'FKB-*') -or ($_.Group -like 'FKB-*') -or ($_.DisplayName -like 'F__K*')`;
/** Rules that belong to the application, from the active policy store. */
export function appFirewallRules() {
  return (
    psJson(
      `$r = @(Get-NetFirewallRule -PolicyStore ActiveStore | Where-Object { ${RULE_FILTER} } | Select-Object Name, DisplayName, Group, @{n='Enabled';e={[string]$_.Enabled}}, @{n='Direction';e={[string]$_.Direction}}, @{n='Action';e={[string]$_.Action}}); ConvertTo-Json -InputObject $r -Compress`,
    ) ?? []
  );
}
/** Saves `Get-NetFirewallRule` (all rules, compact) and the application's own rules, for the artifact. */
export function dumpFirewall(tag) {
  const all = path.join(ARTIFACTS, `firewall-${tag}-all.csv`);
  ps(
    `Get-NetFirewallRule -PolicyStore ActiveStore | Select-Object Name, DisplayName, Group, @{n='Enabled';e={[string]$_.Enabled}}, @{n='Direction';e={[string]$_.Direction}}, @{n='Action';e={[string]$_.Action}}, @{n='Profile';e={[string]$_.Profile}} | Export-Csv -LiteralPath $env:FKB_OUT -NoTypeInformation -Encoding UTF8`,
    { env: { FKB_OUT: all } },
  );
  const own = appFirewallRules();
  writeFileSync(path.join(ARTIFACTS, `firewall-${tag}-app.json`), JSON.stringify(own, null, 2));
  log(`firewall ${tag}: ${own.length} application rule(s)`);
  return own;
}
export function removeAppFirewallRules() {
  ps(`Get-NetFirewallRule -PolicyStore ActiveStore | Where-Object { ${RULE_FILTER} } | Remove-NetFirewallRule`, {
    allowFail: true,
  });
}

// ---- curl ------------------------------------------------------------------------------------------------------------

/** One request with a given curl executable. Returns the HTTP status (0 when none) and the body. */
export function curl(exe, url, { maxTime = 10, extra = [] } = {}) {
  const out = path.join(WORK, `curl-${randomBytes(4).toString('hex')}.out`);
  const r = exec(exe, ['-sS', '--max-time', String(maxTime), '-o', out, '-w', '%{http_code}', ...extra, url], {
    timeout: (maxTime + 10) * 1000,
  });
  let body = '';
  try {
    body = readFileSync(out, 'utf8');
    rmSync(out, { force: true });
  } catch {
    /* nothing was written */
  }
  return { ok: r.code === 0 && /^2\d\d$/.test(r.out), http: Number(r.out) || 0, code: r.code, body, err: r.err };
}

// ---- the application -----------------------------------------------------------------------------------------------

// The runner has no GPU: Chromium's GPU process cannot start there, so it runs inside the browser process.
const APP_ARGS = (process.env.FKB_E2E_APP_ARGS ?? '--disable-gpu --in-process-gpu').split(' ').filter(Boolean);
export const E2E_TOKEN = randomBytes(16).toString('hex');
export const E2E_PORT = Number(process.env.FKB_E2E_CONTROL_PORT || 17555);

/** robocopy: Node's cpSync crashed the process on these Cyrillic paths. Exit codes below 8 mean success. */
export function copyDir(source, target) {
  mkdirSync(path.dirname(target), { recursive: true });
  const r = exec(path.join(SYSTEM32, 'robocopy.exe'), [source, target, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], {
    timeout: 300_000,
  });
  log(`robocopy ${source} -> ${target}: exit ${r.code}`);
  assert(r.code !== null && r.code < 8, `robocopy failed (${r.code}): ${r.out.slice(0, 300)} ${r.err.slice(0, 300)}`);
}

/** Copies the portable build into a Cyrillic folder with a space and returns the path of its exe. */
export function installApp() {
  const source = process.env.FKB_E2E_RELEASE;
  assert(source && existsSync(source), `FKB_E2E_RELEASE must name the portable build folder (got ${source})`);
  const exe = path.join(APP_HOME, 'F__K Blocks.exe');
  if (!existsSync(exe)) copyDir(source, APP_HOME);
  assert(
    existsSync(exe),
    `F__K Blocks.exe was not copied; ${APP_HOME} holds: ${listFiles(APP_HOME).slice(0, 15).join(', ')}; source holds: ${listFiles(source).slice(0, 15).join(', ')}`,
  );
  return exe;
}

// A fresh connection for every call: the control server closes idle keep-alive sockets after five seconds, and a call
// that reused one of them after a long scenario step failed with "fetch failed".
export function rpc(method, params = {}, timeout = 120_000) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ method, ...params });
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: E2E_PORT,
        method: 'POST',
        agent: false,
        timeout,
        headers: {
          'x-fkb-e2e': E2E_TOKEN,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          connection: 'close',
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (response.statusCode !== 200) reject(new Error(`${method}: ${body.error}`));
            else resolve(body.result);
          } catch (error) {
            reject(new Error(`${method}: unreadable answer (${error})`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${method}: no answer in ${timeout} ms`)));
    req.on('error', reject);
    req.end(payload);
  });
}

export class App {
  constructor(exe, userData, extraEnv = {}) {
    this.exe = exe;
    this.userData = userData;
    this.extraEnv = extraEnv;
    this.child = null;
    this.exited = null;
  }
  async start({ manualInit = false } = {}) {
    mkdirSync(this.userData, { recursive: true });
    const out = path.join(ARTIFACTS, `app-stdout-${path.basename(this.userData)}.log`);
    appendFileSync(out, `\n=== start ${new Date().toISOString()} ===\n`);
    const fd = (await import('node:fs')).openSync(out, 'a');
    this.exited = null;
    this.child = spawn(this.exe, APP_ARGS, {
      cwd: path.dirname(this.exe),
      stdio: ['ignore', fd, fd],
      windowsHide: false,
      env: {
        ...process.env,
        FKB_E2E_PORT: String(E2E_PORT),
        FKB_E2E_TOKEN: E2E_TOKEN,
        FKB_E2E_USERDATA: this.userData,
        ...(manualInit ? { FKB_E2E_MANUAL_INIT: '1' } : {}),
        ...this.extraEnv,
      },
    });
    this.child.once('exit', (code) => (this.exited = { code }));
    this.pid = this.child.pid;
    log(`app started, pid ${this.pid}`);
    await waitFor(
      'the application control port',
      async () => {
        if (this.exited) throw new Error(`application exited early with code ${this.exited.code}`);
        return (await rpc('ping', {}, 3000).catch(() => null))?.pong;
      },
      { timeout: 90_000, interval: 700 },
    );
    return this;
  }
  /** Hard kill of the main process only: its children (winws2, sing-box) are left running, as in a crash. */
  crash() {
    log(`crashing the app (pid ${this.pid})`);
    killPid(this.pid);
  }
  async quit(timeout = 40_000) {
    await rpc('quit').catch(() => undefined);
    await waitFor('the application to exit', () => this.exited, { timeout, interval: 300 });
    return this.exited;
  }
  async waitGone(timeout = 15_000) {
    await waitFor('the application to disappear', () => !pidAlive(this.pid), { timeout, interval: 300 });
  }
  /** Copies the logs that carry no secrets into the artifact folder. */
  saveLogs(tag) {
    const target = path.join(ARTIFACTS, `userdata-${tag}`);
    mkdirSync(target, { recursive: true });
    for (const name of ['app.log', 'preferences.json', 'winws2.pid']) {
      try {
        copyFileSync(path.join(this.userData, name), path.join(target, name));
      } catch {
        /* not there */
      }
    }
  }
}

export function listFiles(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
