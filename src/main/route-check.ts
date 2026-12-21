import { get } from 'node:https';
import { isIP } from 'node:net';
import path from 'node:path';
import type { RouteReport, RouteSample, SiteRoute } from '../shared/contracts';
import { appKey, isChatGptPackage } from '../shared/vpn';
import { runCommand } from './vpn-backends';
import { powerShellArgs } from './vpn-killswitch';

// Read established connections only. No remote endpoints or command lines leave PowerShell.
const snapshot = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$interfaces = @{}
Get-NetIPAddress | ForEach-Object { $interfaces[$_.IPAddress] = $_.InterfaceAlias }
$connections = @(Get-NetTCPConnection | Where-Object {
  $_.State -eq 'Established' -and $_.LocalAddress -notmatch '^(127\.|::1$)' -and $interfaces[$_.LocalAddress]
} | Group-Object OwningProcess | ForEach-Object {
  $exe = (Get-Process -Id $_.Name -ErrorAction SilentlyContinue).Path
  if ($exe) {
    $names = @($_.Group | ForEach-Object { $interfaces[$_.LocalAddress] } | Sort-Object -Unique)
    @{path=$exe; adapters=$names; count=$_.Count}
  }
})
$sites = @()
if ($env:FKB_CHECK_SITE) {
  try {
    $sites = @([Net.Dns]::GetHostAddresses($env:FKB_CHECK_SITE) | Select-Object -First 12 | ForEach-Object {
      $ip = $_.IPAddressToString
      $route = Find-NetRoute -RemoteIPAddress $ip -ErrorAction SilentlyContinue | Where-Object DestinationPrefix | Select-Object -First 1
      if ($route) { @{address=$ip; adapter=$route.InterfaceAlias; host=$env:FKB_CHECK_SITE} }
    })
  } catch { $sites = @() }
}
@{connections=$connections; interfaces=$interfaces; sites=$sites} | ConvertTo-Json -Depth 5 -Compress
`;

const probes = ['api.ipify.org', 'checkip.amazonaws.com'] as const;

// Only fixed HTTPS destinations get a request. DNS resolution of a user-supplied host never fetches a URL.
function externalIp(host: (typeof probes)[number]): Promise<SiteRoute | undefined> {
  return new Promise((resolve) => {
    const req = get({ hostname: host, family: 4, agent: false, signal: AbortSignal.timeout(6000) }, (res) => {
      const { localAddress, remoteAddress } = res.socket;
      if (res.statusCode !== 200 || !localAddress || !remoteAddress) {
        res.destroy();
        return resolve(undefined);
      }
      let text = '';
      res.on('error', () => resolve(undefined));
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
        if (text.length > 64) {
          res.destroy();
          resolve(undefined);
        }
      });
      res.on('end', () => {
        const publicIp = text.trim();
        resolve(isIP(publicIp) === 4 ? { host, address: remoteAddress, adapter: localAddress, publicIp } : undefined);
      });
    });
    req.on('error', () => resolve(undefined));
  });
}

function samples(paths: string[], rows: RouteSample[]): RouteSample[] {
  const allowed = new Map<string, string>();
  for (const file of paths) {
    allowed.set(appKey(file), file);
    if (isChatGptPackage(file)) {
      allowed.set(appKey(path.win32.join(path.win32.dirname(file), 'resources', 'codex.exe')), file);
    }
  }
  const apps = new Map<string, RouteSample>();
  for (const row of rows) {
    const file = allowed.get(appKey(row.path));
    if (!file) continue;
    const prev = apps.get(file);
    apps.set(file, {
      path: file,
      count: (prev?.count ?? 0) + row.count,
      adapters: [...new Set([...(prev?.adapters ?? []), ...row.adapters])],
    });
  }
  return [...apps.values()];
}

export async function routeCheck(paths: string[], host?: string): Promise<RouteReport> {
  const fail = (message: string): RouteReport => ({ apps: [], sites: [], message });
  if (!process.env.SystemRoot) return fail('Проверка доступна только в Windows.');
  const name =
    typeof host === 'string'
      ? host
          .trim()
          .replace(/^https?:\/\//i, '')
          .replace(/\/$/, '')
          .toLowerCase()
      : '';
  if (
    host !== undefined &&
    (!name.includes('.') ||
      name.length > 253 ||
      /^[\d.]+$/.test(name) ||
      name.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
  )
    return fail('Укажите домен без пути и данных входа, например www.myip.com.');
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const [result, ips] = await Promise.all([
    runCommand(shell, powerShellArgs(snapshot), 15000, { FKB_CHECK_SITE: name }),
    name ? Promise.all(probes.map(externalIp)) : [],
  ]);
  const error = 'Не удалось прочитать сетевые подключения Windows.';
  if (result.code !== 0) return fail(error);
  try {
    const { connections, interfaces, sites } = JSON.parse(result.output);
    const warnings: string[] = [];
    if (name && !sites.length) warnings.push('Не удалось определить маршрут сайта.');
    for (const [index, ip] of ips.entries()) {
      if (ip) sites.push({ ...ip, adapter: interfaces[ip.adapter] ?? 'Не определён' });
      else warnings.push('Не удалось проверить внешний IP через ' + probes[index] + '.');
    }
    return { apps: samples(paths, connections), sites, ...(warnings.length ? { message: warnings.join(' ') } : {}) };
  } catch {
    return fail(error);
  }
}
