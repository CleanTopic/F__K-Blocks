param([Parameter(Mandatory = $true)][string]$ExePath)
# Makes the packaged portable exe request administrator rights (UAC prompt at launch), so the bundled
# winws2.exe/WinDivert child inherits an elevated token. Only the specified copy is modified.
$ErrorActionPreference = 'Stop'
$exe = [IO.Path]::GetFullPath($ExePath)
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Executable not found: $exe" }
if ([IO.Path]::GetExtension($exe) -ne '.exe') { throw 'ExePath must point to an .exe file.' }

Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class FkbManifestResources {
 public delegate bool EnumLangProc(IntPtr module, IntPtr type, IntPtr name, ushort language, IntPtr param);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr LoadLibraryEx(string name, IntPtr reserved, uint flags);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool FreeLibrary(IntPtr module);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr FindResourceEx(IntPtr module, IntPtr type, IntPtr name, ushort language);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern uint SizeofResource(IntPtr module, IntPtr resource);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr LockResource(IntPtr resource);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool EnumResourceLanguages(IntPtr module, IntPtr type, IntPtr name, EnumLangProc proc, IntPtr param);
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool UpdateResource(IntPtr handle, IntPtr type, IntPtr name, ushort language, byte[] data, uint length);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool EndUpdateResource(IntPtr handle, bool discard);
 public static ushort[] Languages(IntPtr module, IntPtr type, IntPtr name) {
  var list = new List<ushort>();
  EnumResourceLanguages(module, type, name, (m, t, n, l, p) => { list.Add(l); return true; }, IntPtr.Zero);
  return list.ToArray();
 }
}
'@

$RT_MANIFEST = [IntPtr]24
$ID = [IntPtr]1
# LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE: read resources without executing the exe.
$module = [FkbManifestResources]::LoadLibraryEx($exe, [IntPtr]::Zero, 0x22)
if ($module -eq [IntPtr]::Zero) { throw 'Could not load executable resources.' }
try {
    $langs = [FkbManifestResources]::Languages($module, $RT_MANIFEST, $ID)
    if ($langs.Length -ne 1) { throw "Expected exactly one embedded manifest (id 1), found $($langs.Length)." }
    $lang = [uint16]$langs[0]
    $res = [FkbManifestResources]::FindResourceEx($module, $RT_MANIFEST, $ID, $lang)
    if ($res -eq [IntPtr]::Zero) { throw 'Embedded manifest not found.' }
    $size = [FkbManifestResources]::SizeofResource($module, $res)
    $ptr = [FkbManifestResources]::LockResource([FkbManifestResources]::LoadResource($module, $res))
    $data = New-Object byte[] $size
    [Runtime.InteropServices.Marshal]::Copy($ptr, $data, 0, [int]$size)
} finally { [void][FkbManifestResources]::FreeLibrary($module) }

$utf8 = New-Object Text.UTF8Encoding($false)
$xml = $utf8.GetString($data)
if ($xml.Length -gt 0 -and $xml[0] -eq [char]0xFEFF) { $xml = $xml.Substring(1) }
$pattern = '<requestedExecutionLevel\b[^>]*/>'
$found = [regex]::Matches($xml, $pattern)
if ($found.Count -eq 1) {
    $xml = [regex]::Replace($xml, $pattern, '<requestedExecutionLevel level="requireAdministrator" uiAccess="false"/>')
} elseif ($found.Count -eq 0 -and $xml -match '</trustInfo>') {
    $xml = $xml -replace '<security>\s*<requestedPrivileges>\s*</requestedPrivileges>\s*</security>', '<security><requestedPrivileges><requestedExecutionLevel level="requireAdministrator" uiAccess="false"/></requestedPrivileges></security>'
}
if ($xml -notmatch 'requestedExecutionLevel\s+level="requireAdministrator"') { throw 'Could not set requireAdministrator in the embedded manifest.' }
$newData = $utf8.GetBytes($xml)

$handle = [FkbManifestResources]::BeginUpdateResource($exe, $false)
if ($handle -eq [IntPtr]::Zero) { throw "BeginUpdateResource failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
$ok = $false
try {
    if (-not [FkbManifestResources]::UpdateResource($handle, $RT_MANIFEST, $ID, $lang, $newData, [uint32]$newData.Length)) { throw 'Manifest update failed.' }
    $ok = $true
} finally {
    if (-not [FkbManifestResources]::EndUpdateResource($handle, -not $ok)) { throw 'Committing manifest resource failed.' }
}

# Verify the written manifest.
$module = [FkbManifestResources]::LoadLibraryEx($exe, [IntPtr]::Zero, 0x22)
if ($module -eq [IntPtr]::Zero) { throw 'Could not reload executable resources.' }
try {
    $res = [FkbManifestResources]::FindResourceEx($module, $RT_MANIFEST, $ID, $lang)
    $size = [FkbManifestResources]::SizeofResource($module, $res)
    $ptr = [FkbManifestResources]::LockResource([FkbManifestResources]::LoadResource($module, $res))
    $check = New-Object byte[] $size
    [Runtime.InteropServices.Marshal]::Copy($ptr, $check, 0, [int]$size)
} finally { [void][FkbManifestResources]::FreeLibrary($module) }
if ($utf8.GetString($check) -notmatch 'requestedExecutionLevel\s+level="requireAdministrator"') { throw 'Manifest verification failed.' }
Write-Output "Set requireAdministrator manifest on $exe"
