param(
    [Parameter(Mandatory = $true)][string]$ExePath,
    [Parameter(Mandatory = $true)][string]$IconPath
)

$ErrorActionPreference = 'Stop'
$exe = [IO.Path]::GetFullPath($ExePath)
$ico = [IO.Path]::GetFullPath($IconPath)
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Executable not found: $exe" }
if (-not (Test-Path -LiteralPath $ico -PathType Leaf)) { throw "Icon not found: $ico" }
if ([IO.Path]::GetExtension($exe) -ne '.exe') { throw 'ExePath must point to an .exe file.' }

# Windows resource APIs write to the specified packaged copy only.
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WinResources {
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool UpdateResource(IntPtr h, IntPtr type, IntPtr name, ushort lang, byte[] data, uint size);
 [DllImport("kernel32.dll", SetLastError=true)] public static extern bool EndUpdateResource(IntPtr h, bool discard);
}
'@
$bytes = [IO.File]::ReadAllBytes($ico)
if ($bytes.Length -lt 6 -or $bytes[0] -ne 0 -or $bytes[1] -ne 0 -or $bytes[2] -ne 1 -or $bytes[3] -ne 0) { throw 'IconPath is not a valid .ico file.' }
$count = [BitConverter]::ToUInt16($bytes, 4)
if ($count -lt 1 -or $bytes.Length -lt (6 + 16 * $count)) { throw 'ICO directory is invalid.' }
$h = [WinResources]::BeginUpdateResource($exe, $false)
if ($h -eq [IntPtr]::Zero) { throw "BeginUpdateResource failed: $([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
$ok = $false
try {
    $group = New-Object byte[] (6 + 14 * $count)
    [Array]::Copy($bytes, 0, $group, 0, 6)
    for ($i=0; $i -lt $count; $i++) {
        $src = 6 + 16 * $i; $dst = 6 + 14 * $i
        $length = [BitConverter]::ToUInt32($bytes, $src + 8)
        $offset = [BitConverter]::ToUInt32($bytes, $src + 12)
        if ($offset + $length -gt $bytes.Length) { throw 'ICO image data is truncated.' }
        $id = [uint16]($i + 1)
        $img = New-Object byte[] $length
        [Array]::Copy($bytes, [int]$offset, $img, 0, [int]$length)
        $type = [IntPtr]3; $name = [IntPtr]$id
        if (-not [WinResources]::UpdateResource($h,$type,$name,0,$img,[uint32]$img.Length)) { throw 'Writing icon image resource failed.' }
        [Array]::Copy($bytes,$src,$group,$dst,8)
        [Array]::Copy([BitConverter]::GetBytes([uint32]$length),0,$group,$dst+8,4)
        [Array]::Copy([BitConverter]::GetBytes($id),0,$group,$dst+12,2)
    }
    if (-not [WinResources]::UpdateResource($h,[IntPtr]14,[IntPtr]1,0,$group,[uint32]$group.Length)) { throw 'Writing icon group resource failed.' }
    $ok = $true
} finally {
    if (-not [WinResources]::EndUpdateResource($h, -not $ok)) { throw 'Committing Windows resources failed.' }
}
Write-Output "Applied F__K Blocks icon to $exe"
