// Fetches the macOS VPN engine (sing-box, official SagerNet release, GPL-3.0-or-later) into resources/vpn/sing-box.
// The archive is accepted only from github.com and only when its SHA-256 equals the value pinned below (the digest
// GitHub publishes for the release asset). The binary is never committed (resources/vpn is git-ignored).
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const VERSION = '1.14.10';
const ARCHIVES = {
  arm64: {
    file: `sing-box-${VERSION}-darwin-arm64.tar.gz`,
    sha256: '6a50c4b429911288d4a204d26d17030f113bd2158d0aa4493960baba52740675',
  },
  x64: {
    file: `sing-box-${VERSION}-darwin-amd64.tar.gz`,
    sha256: 'f76d7c2a27e2034f142d94b59f3fdd986822dc5ed7b970925e2098704731a993',
  },
};

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

async function main() {
  if (process.platform !== 'darwin') throw new Error('fetch-engines-macos only runs on macOS.');
  const archive = ARCHIVES[process.env.FKB_MAC_ARCH || process.arch];
  if (!archive) throw new Error(`Unsupported CPU architecture: ${process.arch}`);
  const root = path.resolve(__dirname, '..');
  const dest = path.join(root, 'resources', 'vpn', 'sing-box');
  const exe = path.join(dest, 'sing-box');
  const provenanceFile = path.join(dest, 'provenance.json');
  const url = `https://github.com/SagerNet/sing-box/releases/download/v${VERSION}/${archive.file}`;
  if (new URL(url).hostname !== 'github.com') throw new Error('Unexpected download host.');

  if (fs.existsSync(exe) && fs.existsSync(provenanceFile) && !process.argv.includes('--force')) {
    const known = JSON.parse(fs.readFileSync(provenanceFile, 'utf8'));
    if (known.archive_sha256 === archive.sha256 && known.binary_sha256 === sha256(fs.readFileSync(exe))) {
      console.log(`sing-box ${VERSION} already present (${known.binary_sha256.slice(0, 12)}…)`);
      return;
    }
  }

  console.log(`Downloading ${url}`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== archive.sha256) throw new Error('SHA-256 of the downloaded archive does not match the pin.');

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fkb-singbox-'));
  try {
    const tarball = path.join(work, archive.file);
    fs.writeFileSync(tarball, bytes);
    const out = path.join(work, 'x');
    fs.mkdirSync(out);
    const untar = spawnSync('/usr/bin/tar', ['-xzf', tarball, '-C', out], { stdio: 'inherit' });
    if (untar.status !== 0) throw new Error('tar failed');
    const inner = path.join(out, archive.file.replace(/\.tar\.gz$/, ''));
    const binary = fs.readFileSync(path.join(inner, 'sing-box'));
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(exe, binary, { mode: 0o755 });
    fs.copyFileSync(path.join(inner, 'LICENSE'), path.join(dest, 'LICENSE.txt'));
    fs.writeFileSync(
      provenanceFile,
      JSON.stringify(
        {
          project: 'SagerNet/sing-box',
          version: VERSION,
          url,
          archive_sha256: archive.sha256,
          binary_sha256: sha256(binary),
          license: 'GPL-3.0-or-later',
          source: `https://github.com/SagerNet/sing-box/archive/refs/tags/v${VERSION}.tar.gz`,
        },
        null,
        2,
      ) + '\n',
    );
    console.log(`sing-box ${VERSION} installed into resources/vpn/sing-box`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
