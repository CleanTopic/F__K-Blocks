import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import type { InstalledApp } from '../shared/contracts';
import { appKey, normalizeAppPath } from '../shared/vpn';

const MAX_APPS = 300;
const execute = promisify(execFile);

// Fixed script, no paths from the renderer. Do not follow junctions out of either Start Menu.
const discover = String.raw`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'SilentlyContinue'
$apps = @{}
$fixed = [IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq Fixed | ForEach-Object Name
function Add-Program($name, [string]$file) {
  $file = $file.Trim().Trim('"')
  if ($file -notmatch '^[a-z]:\\.+\.exe$' -or $file.Substring(0,3) -notin $fixed) { return }
  if ($apps.ContainsKey($file) -or $apps.Count -ge ${MAX_APPS}) { return }
  if ([IO.File]::Exists($file)) { $apps[$file] = @{ name=$name; path=$file } }
}
$ws = New-Object -ComObject WScript.Shell
$script:remaining = 2500
function Read-Menu([string]$dir, $depth) {
  if ($depth -gt 6 -or $dir -notmatch '^[a-z]:\\' -or $dir.Substring(0,3) -notin $fixed) { return }
  if ([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) { return }
  foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($dir)) {
    if (--$script:remaining -lt 0 -or $apps.Count -ge ${MAX_APPS}) { return }
    $attr = [IO.File]::GetAttributes($entry)
    if ($attr -band [IO.FileAttributes]::ReparsePoint) { continue }
    if ($attr -band [IO.FileAttributes]::Directory) { Read-Menu $entry ($depth+1) }
    elseif ($entry -like '*.lnk') {
      $target = $ws.CreateShortcut($entry).TargetPath
      Add-Program ([IO.Path]::GetFileNameWithoutExtension($entry)) $target
    }
  }
}
Read-Menu ([Environment]::GetFolderPath('Programs')) 0
Read-Menu ([Environment]::GetFolderPath('CommonPrograms')) 0
foreach ($base in 'HKCU:\Software', 'HKLM:\Software', 'HKLM:\Software\WOW6432Node', 'HKCU:\Software\WOW6432Node') {
  Get-ChildItem -LiteralPath "$base\Microsoft\Windows\CurrentVersion\App Paths" | Select-Object -First 500 | ForEach-Object {
    Add-Program ([IO.Path]::GetFileNameWithoutExtension($_.PSChildName)) $_.GetValue('')
  }
}
ConvertTo-Json -InputObject @($apps.Values) -Compress
`;

export function parseInstalledApps(output: string): InstalledApp[] {
  const rows: unknown = JSON.parse(output);
  if (!Array.isArray(rows)) throw new TypeError('Invalid application list');
  const apps = new Map<string, InstalledApp>();
  for (const row of rows) {
    const checked = normalizeAppPath(row?.path);
    if (!checked.ok || typeof row.name !== 'string') continue;
    const name = row.name.trim().slice(0, 128);
    const key = appKey(checked.path);
    if (!name || apps.has(key)) continue;
    apps.set(key, { name, path: checked.path, icon: null });
    if (apps.size >= MAX_APPS) break;
  }
  return [...apps.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export async function scanInstalledApps(readIcon: (file: string) => Promise<string>): Promise<InstalledApp[]> {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return [];
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', discover], {
    windowsHide: true,
    timeout: 8000,
    maxBuffer: 1024 * 1024,
    encoding: 'utf8',
  });
  const apps = parseInstalledApps(stdout);
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < apps.length) {
      const item = apps[next++];
      const icon = await readIcon(item.path).catch(() => null);
      if (!stopped && icon && icon.length <= 16384 && icon.startsWith('data:image/png;base64,')) item.icon = icon;
    }
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.all(Array.from({ length: 4 }, worker)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3000);
      }),
    ]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
  return apps;
}

/** Only an exact path from the latest results can be added without opening the native file chooser. */
export function installedAppCatalog(scan: () => Promise<InstalledApp[]>) {
  let allowed = new Set<string>();
  let pending: Promise<InstalledApp[]> | undefined;
  return {
    list() {
      pending ??= scan()
        .catch(() => [])
        .then((apps) => {
          allowed = new Set(apps.map((item) => item.path));
          return apps;
        })
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
    accepts(value: unknown): value is string {
      return typeof value === 'string' && allowed.has(value);
    },
  };
}
