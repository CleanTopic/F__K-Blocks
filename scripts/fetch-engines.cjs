// Cross-platform entry point of `npm run fetch-engines`. The download itself is PowerShell (scripts/fetch-engines.ps1)
// because the engines are Windows binaries; on macOS scripts/fetch-engines-macos.cjs fetches sing-box.
const { spawnSync } = require('node:child_process');
const path = require('node:path');

if (process.platform === 'darwin') {
  // macOS: sing-box only (TUN through administrator rights). Nothing else of the VPN stack exists there.
  const result = spawnSync(
    process.execPath,
    [path.join(__dirname, 'fetch-engines-macos.cjs'), ...process.argv.slice(2)],
    {
      stdio: 'inherit',
    },
  );
  process.exit(result.status ?? 1);
}
if (process.platform !== 'win32') {
  console.log('fetch-engines: the VPN engines are Windows binaries; nothing to do on this system.');
  process.exit(0);
}
const script = path.join(__dirname, 'fetch-engines.ps1');
// Drop the inherited PSModulePath (pwsh 7 parent) so Windows PowerShell 5.1 resolves its own modules.
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
const result = spawnSync(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...process.argv.slice(2)],
  { stdio: 'inherit', shell: false, env },
);
process.exit(result.status ?? 1);
