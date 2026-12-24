import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { InstalledApp } from '../shared/contracts';
import { readdir, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { appKey, isMacBundle, normalizeAppPath } from '../shared/vpn';
import { powerShellArgs } from './vpn-killswitch';
import { powerShellExe } from './windows-paths';

const MAX_APPS = 2000;
const execute = promisify(execFile);

// Fixed script. Only local drives, bounded walks, no junctions or renderer-supplied paths.
// shortcut: the walks visit at most 1000 folders per Start/Desktop location, 1500 in the program directories and 2200
// per drive for game libraries, and the list holds 2000 programs (MAX_APPS). Raise them, or index in the background,
// when a user's program is missing from a very large installation.
const discover = String.raw`
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'SilentlyContinue'
$apps = @{}
$fixed = [IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq Fixed | ForEach-Object Name
function Add-Program($name, [string]$file) {
  $file = $file.Trim().Trim('"')
  if (!$name -or $file -notmatch '^[a-z]:\\.+\.exe$' -or $file.Substring(0,3) -notin $fixed) { return }
  if ($apps.ContainsKey($file) -or $apps.Count -ge ${MAX_APPS}) { return }
  if ([IO.File]::Exists($file) -and !([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint)) {
    $apps[$file] = @{ name=$name; path=$file }
  }
}
$ws = New-Object -ComObject WScript.Shell
function Read-Programs([string]$dir, $depth, $links) {
  if ($dir -notmatch '^[a-z]:\\' -or $dir.Substring(0,3) -notin $fixed) { return }
  if (![IO.Directory]::Exists($dir) -or ([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint)) { return }
  if (--$script:remaining -lt 0 -or $apps.Count -ge ${MAX_APPS}) { return }
  try {
    if ($links) {
      foreach ($entry in [IO.Directory]::EnumerateFiles($dir,'*.lnk')) {
        if ([IO.File]::GetAttributes($entry) -band [IO.FileAttributes]::ReparsePoint) { continue }
        Add-Program ([IO.Path]::GetFileNameWithoutExtension($entry)) ($ws.CreateShortcut($entry).TargetPath)
      }
    }
    foreach ($entry in [IO.Directory]::EnumerateFiles($dir,'*.exe')) {
      $name = [IO.Path]::GetFileNameWithoutExtension($entry)
      if ($name -notmatch '^(unins\d*|uninstall.*|setup|updater?|crashpad_handler)$') { Add-Program $name $entry }
    }
    if ($depth -gt 0) {
      foreach ($sub in [IO.Directory]::EnumerateDirectories($dir)) {
        if ($script:remaining -le 0 -or $apps.Count -ge ${MAX_APPS}) { return }
        Read-Programs $sub ($depth-1) $links
      }
    }
  } catch { return }
}
foreach ($folder in 'Programs','CommonPrograms','DesktopDirectory','CommonDesktopDirectory') {
  $script:remaining = 1000
  $depth = if ($folder -like '*Desktop*') { 1 } else { 6 }
  Read-Programs ([Environment]::GetFolderPath($folder)) $depth $true
}
# Store shortcuts identify an application by family!id, not by an executable path.
$startNames = @{}
Get-StartApps | Where-Object AppID -like '*!*' | ForEach-Object {
  $family, $id = $_.AppID.Split('!',2)
  if (!$startNames.ContainsKey($family)) { $startNames[$family] = @{} }
  $startNames[$family][$id] = $_.Name
}
foreach ($package in (Get-AppxPackage -PackageTypeFilter Main)) {
  $names = $startNames[$package.PackageFamilyName]
  if (!$names) { continue }
  $root = $package.InstallLocation
  if (!$root -or $root -notmatch '^[a-z]:\\' -or $root.Substring(0,3) -notin $fixed) { continue }
  try {
    $manifest = Get-AppxPackageManifest -Package $package.PackageFullName
    foreach ($entry in $manifest.Package.Applications.Application) {
      $name = $names[$entry.Id]
      $exe = ([string]$entry.Executable).Replace('/','\')
      if (!$name -or $exe -notmatch '\.exe$' -or $exe -match '^\\|:|(^|\\)\.\.?(\\|$)') { continue }
      Add-Program $name ([IO.Path]::Combine($root,$exe))
    }
  } catch { continue }
}
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
Get-Process | Where-Object SessionId -eq $session | ForEach-Object {
  if ($_.Path -and !$_.Path.StartsWith("$env:SystemRoot\",[StringComparison]::OrdinalIgnoreCase)) {
    Add-Program $_.ProcessName $_.Path
  }
}
foreach ($base in 'HKCU:\Software', 'HKLM:\Software', 'HKLM:\Software\WOW6432Node', 'HKCU:\Software\WOW6432Node') {
  Get-ChildItem -LiteralPath "$base\Microsoft\Windows\CurrentVersion\App Paths" | ForEach-Object {
    Add-Program ([IO.Path]::GetFileNameWithoutExtension($_.PSChildName)) $_.GetValue('')
  }
  Get-ChildItem -LiteralPath "$base\Microsoft\Windows\CurrentVersion\Uninstall" | ForEach-Object {
    $icon = [Environment]::ExpandEnvironmentVariables([string]$_.GetValue('DisplayIcon')) -replace ',\s*-?\d+$',''
    if ($icon -match '\.exe"?$') { Add-Program $_.GetValue('DisplayName') $icon }
  }
}
foreach ($dir in "$env:LOCALAPPDATA\Programs",$env:ProgramFiles,[Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) {
  $script:remaining = 1500
  Read-Programs $dir 2 $false
}
# Game executables often live in <title>\Binaries\Win64, away from the launcher.
foreach ($drive in $fixed) {
  $script:remaining = 2200
  foreach ($folder in 'SteamLibrary\steamapps\common','Program Files (x86)\Steam\steamapps\common','Program Files\Epic Games','XboxGames','Games','Riot Games') {
    Read-Programs ($drive + $folder) 4 $false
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

export async function scanMacApps(roots: string[]): Promise<InstalledApp[]> {
  const apps: InstalledApp[] = [];
  async function visit(root: string, depth: number) {
    const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (depth || error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (apps.length >= MAX_APPS) return;
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const path = join(root, entry.name);
      if (entry.name.endsWith('.app')) {
        if (
          await access(join(path, 'Contents', 'Info.plist')).then(
            () => true,
            () => false,
          )
        )
          apps.push({ path, name: entry.name.slice(0, -4), icon: null });
      } else if (depth < 2) await visit(path, depth + 1);
    }
  }
  for (const root of roots) await visit(root, 0);
  return apps.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export async function scanInstalledApps(): Promise<InstalledApp[]> {
  if (process.platform === 'darwin') {
    const apps = await scanMacApps([
      '/Applications',
      '/System/Applications',
      '/System/Volumes/Preboot/Cryptexes/App/System/Applications',
      join(homedir(), 'Applications'),
    ]);
    return apps.filter((app) => isMacBundle(app.path));
  }
  if (process.platform !== 'win32' || !process.env.SystemRoot) return [];
  const { stdout } = await execute(powerShellExe(), powerShellArgs(discover), {
    windowsHide: true,
    // shortcut: one 60 s budget for a cold machine with a slow disk or antivirus (was 15 s); stream partial results if it is still too short.
    timeout: 60000,
    maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8',
  });
  return parseInstalledApps(stdout);
}

/**
 * Only an exact path from the latest results can be added without opening the native file chooser. A failed scan
 * (timeout, PowerShell error) keeps the previous results and is reported to the caller: an empty answer would make
 * Sandbox refuse every program and stop `followStoreUpdates` from repairing Store paths.
 */
export function installedAppCatalog(scan: () => Promise<InstalledApp[]>, onError?: (error: unknown) => void) {
  let allowed = new Set<string>();
  let latest: InstalledApp[] = [];
  let pending: Promise<InstalledApp[]> | undefined;
  return {
    list() {
      pending ??= scan()
        .then((apps) => {
          latest = apps;
          allowed = new Set(apps.map((item) => item.path));
          return apps;
        })
        .catch((error: unknown) => {
          onError?.(error);
          throw error;
        })
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
    /** The last successful results, for callers that can work with a stale list. */
    cached: () => latest,
    paths: () => [...allowed],
    accepts(value: unknown): value is string {
      return typeof value === 'string' && allowed.has(value);
    },
  };
}
