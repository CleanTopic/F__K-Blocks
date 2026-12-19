const { execFileSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
if (process.platform === 'darwin') {
  mkdirSync('out/macos', { recursive: true });
  execFileSync(
    'xcrun',
    [
      'swiftc',
      '-module-cache-path',
      'out/swift-cache',
      '-O',
      'native/macos/BrowserProxy.swift',
      '-o',
      'out/macos/browser-proxy',
    ],
    { stdio: 'inherit' },
  );
}
