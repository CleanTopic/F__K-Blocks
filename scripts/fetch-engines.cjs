// Cross-platform entry point of `npm run fetch-engines`. The download itself is PowerShell (scripts/fetch-engines.ps1)
// because the engines are Windows binaries; on other systems there is nothing to fetch.
const { spawnSync } = require('node:child_process');
const path = require('node:path');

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
