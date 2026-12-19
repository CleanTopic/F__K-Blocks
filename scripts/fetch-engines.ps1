<#
Downloads the VPN engines of the experimental VPN into resources/vpn/ and verifies pinned SHA-256 sums.

  sing-box   official release of SagerNet/sing-box (GPL-3.0-or-later): used for VLESS profiles
  amneziawg  official MSI of amnezia-vpn/amneziawg-windows-client (MIT): used for AmneziaWG profiles

Nothing downloaded is committed (resources/vpn is ignored by git). Nothing is executed except the Windows
Installer in administrative-extract mode (msiexec /a), which only unpacks files. To update an engine: change the
version and the SHA-256 below (take the SHA-256 from the release page, compare with a second source) and rerun.
Usage: pwsh scripts/fetch-engines.ps1 [-Force]
#>
param([switch]$Force)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
function Get-Sha256Hex([string]$Path) { $s = [System.IO.File]::OpenRead($Path); try { $h = [System.Security.Cryptography.SHA256]::Create(); try { -join ($h.ComputeHash($s) | ForEach-Object { $_.ToString('x2') }) } finally { $h.Dispose() } } finally { $s.Dispose() } }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$target = Join-Path $root 'resources\vpn'

$engines = @(
    @{
        Name = 'sing-box'
        Version = '1.14.10'
        Url = 'https://github.com/SagerNet/sing-box/releases/download/v1.14.10/sing-box-1.14.10-windows-amd64.zip'
        Sha256 = 'd7511909646e200c4e37ca518755d9c111d890eb41db7314e88c92c5f8005a77'
        Kind = 'zip'
        Exe = 'sing-box.exe'
        License = 'https://github.com/SagerNet/sing-box/blob/v1.14.10/LICENSE'
        Source = 'https://github.com/SagerNet/sing-box/archive/refs/tags/v1.14.10.tar.gz'
        SpdxLicense = 'GPL-3.0-or-later'
    },
    @{
        Name = 'amneziawg'
        Version = '3.1.0'
        Url = 'https://github.com/amnezia-vpn/amneziawg-windows-client/releases/download/3.1.0/amneziawg-amd64-3.1.0.msi'
        Sha256 = 'a1b48ea8699cd347832a3691d832004574ef8ad65bcf887611ac8acb99b7de8b'
        Kind = 'msi'
        Exe = 'amneziawg.exe'
        License = 'https://github.com/amnezia-vpn/amneziawg-windows-client/blob/3.1.0/COPYING'
        Source = 'https://github.com/amnezia-vpn/amneziawg-windows-client/archive/refs/tags/3.1.0.tar.gz'
        SpdxLicense = 'MIT'
    }
)

New-Item -ItemType Directory -Force -Path $target | Out-Null
$work = Join-Path ([IO.Path]::GetTempPath()) ("fkb-engines-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    foreach ($engine in $engines) {
        $dest = Join-Path $target $engine.Name
        $exePath = Join-Path $dest $engine.Exe
        $marker = Join-Path $dest 'provenance.json'
        if ((Test-Path -LiteralPath $exePath) -and (Test-Path -LiteralPath $marker) -and -not $Force) {
            $known = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
            if ($known.sha256 -eq $engine.Sha256) { Write-Output "$($engine.Name) $($engine.Version): already installed"; continue }
        }
        if ($engine.Url -notmatch '^https://github\.com/') { throw "Unexpected download host for $($engine.Name)." }
        $archive = Join-Path $work ([IO.Path]::GetFileName($engine.Url))
        Write-Output "$($engine.Name) $($engine.Version): downloading"
        Invoke-WebRequest -Uri $engine.Url -OutFile $archive -MaximumRedirection 5
        $actual = Get-Sha256Hex $archive
        if ($actual -ne $engine.Sha256) { throw "SHA-256 mismatch for $($engine.Name): expected $($engine.Sha256), got $actual. Nothing was installed." }

        $unpacked = Join-Path $work $engine.Name
        New-Item -ItemType Directory -Path $unpacked | Out-Null
        if ($engine.Kind -eq 'zip') {
            [System.IO.Compression.ZipFile]::ExtractToDirectory($archive, $unpacked)
        } else {
            # Administrative extract: unpacks the files, installs nothing, changes nothing in the system.
            $log = Join-Path $work "$($engine.Name).log"
            $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/a', "`"$archive`"", '/qn', "TARGETDIR=`"$unpacked`"", '/l*v', "`"$log`"") -Wait -PassThru
            if ($proc.ExitCode -ne 0) { throw "msiexec /a failed for $($engine.Name) (exit code $($proc.ExitCode))." }
        }
        $found = @(Get-ChildItem -LiteralPath $unpacked -Recurse -File -Filter $engine.Exe)
        if ($found.Count -ne 1) { throw "Expected exactly one $($engine.Exe) in the $($engine.Name) archive, found $($found.Count)." }

        if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force }
        New-Item -ItemType Directory -Path $dest | Out-Null
        Copy-Item -LiteralPath $found[0].FullName -Destination $exePath
        foreach ($extra in @(Get-ChildItem -LiteralPath $found[0].DirectoryName -File | Where-Object { $_.Name -match '^(LICENSE|COPYING|NOTICE)' -or $_.Name -eq 'libcronet.dll' })) {
            Copy-Item -LiteralPath $extra.FullName -Destination $dest
        }
        [ordered]@{
            name = $engine.Name; version = $engine.Version; url = $engine.Url; sha256 = $engine.Sha256
            license = $engine.SpdxLicense; licenseUrl = $engine.License; sourceUrl = $engine.Source
        } | ConvertTo-Json | Set-Content -LiteralPath $marker -Encoding UTF8
        Write-Output "$($engine.Name) $($engine.Version): installed to $dest"
    }
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
