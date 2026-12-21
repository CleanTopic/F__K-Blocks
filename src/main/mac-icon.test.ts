import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe.skipIf(process.platform !== 'darwin')('macOS app icon', () => {
  it('builds an icns with every iconset size', () => {
    execFileSync('node', ['scripts/build-mac-icon.cjs'], { stdio: 'ignore' });
    const icns = readFileSync('out/macos/icon.icns');
    expect(icns.subarray(0, 4).toString()).toBe('icns');
    // ic07..ic14 + icp4/icp5 variants: 16–512 and their @2x, ending with 1024.
    for (const type of ['ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']) {
      expect(icns.includes(type)).toBe(true);
    }
    const png = readFileSync('out/macos/icon.png');
    expect(png.readUInt32BE(16)).toBe(1024);
    expect(png.readUInt32BE(20)).toBe(1024);
  }, 120_000);
});
