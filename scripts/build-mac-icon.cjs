// Builds out/macos/icon.icns (bundle icon) and out/macos/icon.png (dev Dock icon) from native/macos/AppIcon.swift.
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, rmSync } = require('node:fs');
if (process.platform === 'darwin') {
  mkdirSync('out/macos', { recursive: true });
  const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
  run('xcrun', [
    'swiftc',
    '-module-cache-path',
    'out/swift-cache',
    '-O',
    'native/macos/AppIcon.swift',
    '-o',
    'out/macos/app-icon',
  ]);
  rmSync('out/macos/icon.iconset', { recursive: true, force: true });
  run('out/macos/app-icon', ['out/macos/icon.iconset']);
  run('iconutil', ['-c', 'icns', 'out/macos/icon.iconset', '-o', 'out/macos/icon.icns']);
  copyFileSync('out/macos/icon.iconset/icon_512x512@2x.png', 'out/macos/icon.png');
}
