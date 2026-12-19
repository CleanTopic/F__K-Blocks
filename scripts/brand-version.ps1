param([Parameter(Mandatory=$true)][string]$ExePath, [string]$Version)
$ErrorActionPreference='Stop'
$exe=[IO.Path]::GetFullPath($ExePath)
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Target executable not found' }
$repoRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $Version) { $Version = [string](Get-Content -LiteralPath (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json).version }
# $Version is X.Y.Z or a pre-release X.Y.Z-beta.N / X.Y.Z-rc.N. FileVersion is numeric (X.Y.Z.0),
# ProductVersion (AssemblyInformationalVersion) keeps the full string.
if ($Version -notmatch '^(\d+)\.(\d+)\.(\d+)(-(beta|rc)\.[1-9]\d*)?$') { throw 'Windows version must be X.Y.Z, X.Y.Z-beta.N or X.Y.Z-rc.N.' }
$versionParts = @($Matches[1], $Matches[2], $Matches[3])
foreach ($part in $versionParts) { if ([long]$part -gt 65535) { throw 'Each Windows version component must be at most 65535.' } }
$numericVersion = "$($Matches[1]).$($Matches[2]).$($Matches[3])"
$fileVersion = "$numericVersion.0"
$csc=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class FkbVersionResources {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr LoadLibraryEx(string name, IntPtr reserved, uint flags);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeLibrary(IntPtr module);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr FindResource(IntPtr module, IntPtr name, IntPtr type);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern uint SizeofResource(IntPtr module, IntPtr resource);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr LockResource(IntPtr resource);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool UpdateResource(IntPtr handle, IntPtr type, IntPtr name, ushort language, byte[] data, uint length);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool EndUpdateResource(IntPtr handle, bool discard);
}
"@
$workRoot=Join-Path $repoRoot '.fkb-version-work'
[IO.Directory]::CreateDirectory($workRoot) | Out-Null
$dir=Join-Path $workRoot ('fkb-version-'+[guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($dir) | Out-Null
try {
 $source=Join-Path $dir 'version.cs'; $stub=Join-Path $dir 'F__K Blocks.exe'
 $code=@('using System.Reflection;', '[assembly: AssemblyTitle("F__K Blocks")]', '[assembly: AssemblyProduct("F__K Blocks")]', '[assembly: AssemblyDescription("F__K Blocks")]', "[assembly: AssemblyVersion(`"$fileVersion`")]", "[assembly: AssemblyFileVersion(`"$fileVersion`")]", "[assembly: AssemblyInformationalVersion(`"$Version`")]", 'class Stub { static void Main() {} }')
 [IO.File]::WriteAllLines($source,$code)
 & $csc /nologo /target:exe "/out:$stub" $source
 if ($LASTEXITCODE -ne 0) { throw 'Version resource generation failed' }
 $module=[FkbVersionResources]::LoadLibraryEx($stub,[IntPtr]::Zero,2)
 if ($module -eq [IntPtr]::Zero) { throw 'Could not load generated resource' }
 try {
  $resource=[FkbVersionResources]::FindResource($module,[IntPtr]1,[IntPtr]16)
  if ($resource -eq [IntPtr]::Zero) { throw 'Version resource not found' }
  $size=[FkbVersionResources]::SizeofResource($module,$resource)
  $ptr=[FkbVersionResources]::LockResource([FkbVersionResources]::LoadResource($module,$resource))
  $data=New-Object byte[] $size; [Runtime.InteropServices.Marshal]::Copy($ptr,$data,0,[int]$size)
 } finally { [void][FkbVersionResources]::FreeLibrary($module) }
 $handle=[FkbVersionResources]::BeginUpdateResource($exe,$false)
 if ($handle -eq [IntPtr]::Zero) { throw 'Could not open target resources' }
 $ok=$false
 try {
  if (-not [FkbVersionResources]::UpdateResource($handle,[IntPtr]16,[IntPtr]1,1033,$data,[uint32]$data.Length)) { throw 'Version update failed' }
  $ok=$true
 } finally { if (-not [FkbVersionResources]::EndUpdateResource($handle, -not $ok)) { throw 'Version resource commit failed' } }
} finally {
 $actualDir=[IO.Path]::GetFullPath($dir)
 if ([IO.Path]::GetDirectoryName($actualDir) -eq [IO.Path]::GetFullPath($workRoot) -and [IO.Path]::GetFileName($actualDir) -like 'fkb-version-*') { Remove-Item -LiteralPath $actualDir -Recurse -Force }
 if ((Test-Path -LiteralPath $workRoot) -and -not (Get-ChildItem -LiteralPath $workRoot -Force | Select-Object -First 1)) { Remove-Item -LiteralPath $workRoot -Force }
}
