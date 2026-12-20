param()
$ErrorActionPreference = 'Stop'
function Get-Sha256Hex([string]$Path) { $s = [System.IO.File]::OpenRead($Path); try { $h = [System.Security.Cryptography.SHA256]::Create(); try { -join ($h.ComputeHash($s) | ForEach-Object { $_.ToString('x2') }) } finally { $h.Dispose() } } finally { $s.Dispose() } }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$version = [string]$pkg.version
# Release (X.Y.Z) or pre-release (X.Y.Z-beta.N, X.Y.Z-rc.N); scripts/release-tag.cjs has the same rule for tags.
if ($version -notmatch '^\d+\.\d+\.\d+(-(beta|rc)\.[1-9]\d*)?$') { throw 'Expected X.Y.Z, X.Y.Z-beta.N or X.Y.Z-rc.N as the version in package.json.' }
$releaseName = "F__K Blocks-$version-win-x64"
$destination = Join-Path $root (Join-Path 'release' $releaseName)
$electron = Join-Path $root 'node_modules\electron\dist'
$appOut = Join-Path $root 'out'
$zapret = Join-Path $root 'resources\zapret2'
$vpnEngines = Join-Path $root 'resources\vpn'
$vpnNotices = Join-Path $root 'build\third-party-vpn.txt'
$licenseFile = Join-Path $root 'LICENSE'
$thirdPartyNotices = Join-Path $root 'THIRD_PARTY_NOTICES.md'
$icon = Join-Path $root 'build\icon.ico'
$brandIcon = Join-Path $root 'scripts\brand-windows.ps1'
$brandVersion = Join-Path $root 'scripts\brand-version.ps1'
$adminManifest = Join-Path $root 'scripts\set-admin-manifest.ps1'
$fontDir = Join-Path $root 'src\renderer\src\fonts'
$readmeSource = Join-Path $root 'build\readme-ru.txt'
# "ПРОЧТИ.txt" built from code points so the script stays ASCII-safe under Windows PowerShell 5.1.
$readmeName = (-join ([char[]](0x41F, 0x420, 0x41E, 0x427, 0x422, 0x418))) + '.txt'

# Validate the complete input set before creating or replacing any release files.
foreach ($required in @((Join-Path $electron 'electron.exe'), (Join-Path $appOut 'main\index.js'), (Join-Path $appOut 'preload\index.cjs'), (Join-Path $appOut 'renderer\index.html'), $zapret, (Join-Path $zapret 'winws2.exe'), (Join-Path $zapret 'LICENSE.txt'), (Join-Path $zapret 'LICENSE-WINDIVERT.txt'), (Join-Path $zapret 'LICENSE-LUAJIT.txt'), (Join-Path $zapret 'THIRD_PARTY_NOTICES.txt'), (Join-Path $zapret 'provenance.json'), (Join-Path $fontDir 'Onest.ttf'), (Join-Path $fontDir 'OFL.txt'), $icon, $readmeSource, $licenseFile, $thirdPartyNotices, $brandIcon, $brandVersion, $adminManifest)) {
    if (-not (Test-Path -LiteralPath $required)) { throw "Required packaging input is missing: $required" }
}
if (Test-Path -LiteralPath $destination) { throw "Release destination already exists; refusing to overwrite: $destination" }
$buildEntries = @((Join-Path $appOut 'main\index.js'), (Join-Path $appOut 'preload\index.cjs'), (Join-Path $appOut 'renderer\index.html'))
$oldestBuild = ($buildEntries | ForEach-Object { (Get-Item -LiteralPath $_).LastWriteTimeUtc } | Sort-Object | Select-Object -First 1)
$productionSources = @(Get-ChildItem -LiteralPath (Join-Path $root 'src') -File -Recurse | Where-Object { $_.Name -notmatch '\.test\.' })
$newerSources = @($productionSources | Where-Object { $_.LastWriteTimeUtc -gt $oldestBuild })
if ($newerSources.Count -gt 0) { throw 'The application build is older than source files. Run npm run build before packaging.' }
$mainCode = Get-Content -LiteralPath (Join-Path $appOut 'main\index.js') -Raw
$externalImports = [regex]::Matches($mainCode, '(?m)^\s*import\s+(?:[^\r\n]*?\s+from\s+)?["'']([^"'']+)["'']')
foreach ($import in $externalImports) {
    $module = $import.Groups[1].Value
    if ($module -ne 'electron' -and -not $module.StartsWith('node:') -and -not $module.StartsWith('./') -and -not $module.StartsWith('../')) {
        throw "External main-process dependency is not included in the portable package: $module"
    }
}
# Experimental VPN engines come from scripts/fetch-engines.ps1 (not committed). A package without them still works:
# the VPN screen then reports that the engine is not installed. When they are present they must be complete.
$vpnPresent = Test-Path -LiteralPath $vpnEngines
if ($vpnPresent) {
    foreach ($required in @((Join-Path $vpnEngines 'sing-box\sing-box.exe'), (Join-Path $vpnEngines 'sing-box\provenance.json'), (Join-Path $vpnEngines 'amneziawg\amneziawg.exe'), (Join-Path $vpnEngines 'amneziawg\provenance.json'), $vpnNotices)) {
        if (-not (Test-Path -LiteralPath $required)) { throw "VPN engine input is incomplete: $required. Run npm run fetch-engines." }
    }
}
$zapretFiles = @(Get-ChildItem -LiteralPath $zapret -File -Recurse)
if ($zapretFiles.Count -eq 0) { throw "Bundled engine directory is empty: $zapret" }

$appRoot = Join-Path $destination 'resources\app'
$appResources = Join-Path $destination 'resources'
try {
    New-Item -ItemType Directory -Path $destination | Out-Null
    Get-ChildItem -LiteralPath $electron -Force | Copy-Item -Destination $destination -Recurse -Force
    # Keep local previews, Electron caches and diagnostic scripts out of the portable build.
    $runtimeOut = New-Item -ItemType Directory -Path (Join-Path $appRoot 'out') -Force
    foreach ($part in 'main', 'preload', 'renderer') {
        Copy-Item -LiteralPath (Join-Path $appOut $part) -Destination $runtimeOut.FullName -Recurse
    }
    Copy-Item -LiteralPath $zapret -Destination (Join-Path $appResources 'zapret2') -Recurse
    if ($vpnPresent) {
        Copy-Item -LiteralPath $vpnEngines -Destination (Join-Path $appResources 'vpn') -Recurse
        Copy-Item -LiteralPath $vpnNotices -Destination (Join-Path $appResources 'vpn\THIRD_PARTY_NOTICES.txt')
    }
    Copy-Item -LiteralPath $fontDir -Destination (Join-Path $appResources 'fonts') -Recurse
    Copy-Item -LiteralPath $icon -Destination (Join-Path $appResources 'icon.ico')
    Copy-Item -LiteralPath $readmeSource -Destination (Join-Path $destination $readmeName)
    Copy-Item -LiteralPath $licenseFile -Destination (Join-Path $destination 'LICENSE')
    Copy-Item -LiteralPath $thirdPartyNotices -Destination (Join-Path $destination 'THIRD_PARTY_NOTICES.md')
    $appPackage = [ordered]@{ name='f-k-blocks'; productName='F__K Blocks'; version=$version; type='module'; main='out/main/index.js' }
    $appPackage | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $appRoot 'package.json') -Encoding UTF8
    $exe = Join-Path $destination 'F__K Blocks.exe'
    Move-Item -LiteralPath (Join-Path $destination 'electron.exe') -Destination $exe
    $defaultAsar = Join-Path $destination 'resources\default_app.asar'
    if (Test-Path -LiteralPath $defaultAsar) { Remove-Item -LiteralPath $defaultAsar -Force }
    & (Join-Path $root 'scripts\brand-windows.ps1') -ExePath $exe -IconPath $icon
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw 'Icon branding failed.' }
    & (Join-Path $root 'scripts\brand-version.ps1') -ExePath $exe -Version $version
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw 'Version branding failed.' }
    & (Join-Path $root 'scripts\set-admin-manifest.ps1') -ExePath $exe
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw 'Administrator manifest update failed.' }
    # The app runs elevated: switch off ELECTRON_RUN_AS_NODE, NODE_OPTIONS and --inspect so the exe cannot be used as a Node shell.
    & node (Join-Path $root 'scripts\flip-fuses.cjs') $exe
    if ($LASTEXITCODE -ne 0) { throw 'Switching off Electron fuses failed.' }
    # Integrity: the engines run elevated, so the copied files must equal the sums embedded in the application code
    # (src/main/integrity.generated.ts, generated from provenance.json) and the VPN pins derived in this build (resources\vpn-pins.json, from archives verified against the SHA-256 in fetch-engines.ps1).
    $generatedModule = Get-Content -LiteralPath (Join-Path $root 'src\main\integrity.generated.ts') -Raw
    $provenance = Get-Content -LiteralPath (Join-Path $zapret 'provenance.json') -Raw | ConvertFrom-Json
    foreach ($component in $provenance.components) {
        $copied = Join-Path (Join-Path $appResources 'zapret2') ($component.path -replace '/', '\')
        if (-not (Test-Path -LiteralPath $copied)) { throw "Bundled engine file is missing: $($component.path)" }
        $actual = Get-Sha256Hex $copied
        if ($actual -ne $component.sha256) { throw "SHA-256 mismatch for bundled $($component.path): expected $($component.sha256), got $actual." }
        if (-not $generatedModule.Contains($component.sha256)) { throw "integrity.generated.ts is stale for $($component.path). Run npm run gen:integrity and rebuild." }
    }
    if ($vpnPresent) {
        $pinsFile = Join-Path $root 'resources\vpn-pins.json'
        if (-not (Test-Path -LiteralPath $pinsFile)) { throw 'resources\vpn-pins.json is missing. Run npm run fetch-engines, npm run pin:vpn and rebuild.' }
        $pins = Get-Content -LiteralPath $pinsFile -Raw | ConvertFrom-Json
        foreach ($engineName in @('sing-box', 'amneziawg')) {
            $enginePins = $pins.$engineName
            if (-not $enginePins) { throw "No pinned SHA-256 for the $engineName engine. Run npm run pin:vpn and rebuild." }
            foreach ($pin in $enginePins.PSObject.Properties) {
                $copied = Join-Path (Join-Path (Join-Path $appResources 'vpn') $engineName) $pin.Name
                if (-not (Test-Path -LiteralPath $copied)) { throw "VPN engine file is missing: $engineName\$($pin.Name)" }
                $actual = Get-Sha256Hex $copied
                if ($actual -ne $pin.Value) { throw "SHA-256 mismatch for $engineName\$($pin.Name): expected $($pin.Value), got $actual." }
                if (-not $generatedModule.Contains($pin.Value)) { throw "integrity.generated.ts is stale for $engineName\$($pin.Name). Run npm run gen:integrity and rebuild." }
            }
        }
    }
    foreach ($required in @($exe, (Join-Path $appRoot 'package.json'), (Join-Path $appRoot 'out\main\index.js'), (Join-Path $appRoot 'out\preload\index.cjs'), (Join-Path $appRoot 'out\renderer\index.html'), (Join-Path $appResources 'icon.ico'), (Join-Path $destination $readmeName), (Join-Path $appResources 'zapret2\LICENSE.txt'), (Join-Path $appResources 'zapret2\LICENSE-WINDIVERT.txt'), (Join-Path $appResources 'zapret2\LICENSE-LUAJIT.txt'), (Join-Path $appResources 'zapret2\THIRD_PARTY_NOTICES.txt'), (Join-Path $appResources 'fonts\Onest.ttf'), (Join-Path $appResources 'fonts\OFL.txt'))) {
        if (-not (Test-Path -LiteralPath $required)) { throw "Release verification failed: $required" }
    }
    Write-Output "Portable release prepared: $destination"
} catch {
    # Keep a failed partial release for inspection; never delete an existing directory.
    Write-Warning "Packaging failed. Inspect the incomplete destination before retrying: $destination"
    throw
}
