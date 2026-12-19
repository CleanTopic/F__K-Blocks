// Turns off the Electron features that let a user-controlled environment variable or command line turn the
// elevated app into a generic Node interpreter or debugger: ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect.
// Usage: node scripts/flip-fuses.cjs <path to the Electron executable>   (run by scripts/package-windows.ps1)
const path = require('node:path');
const { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options, FuseState } = require('@electron/fuses');

async function main() {
  const exe = process.argv[2];
  if (!exe || !path.isAbsolute(exe))
    throw new Error('Usage: node scripts/flip-fuses.cjs <absolute path to the executable>');
  await flipFuses(exe, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
  });
  const wire = await getCurrentFuseWire(exe);
  for (const option of [
    FuseV1Options.RunAsNode,
    FuseV1Options.EnableNodeOptionsEnvironmentVariable,
    FuseV1Options.EnableNodeCliInspectArguments,
  ]) {
    if (wire[option] !== FuseState.DISABLE) throw new Error(`Fuse ${FuseV1Options[option]} is still enabled.`);
  }
  console.log('Electron fuses: RunAsNode, NODE_OPTIONS and --inspect are disabled.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
