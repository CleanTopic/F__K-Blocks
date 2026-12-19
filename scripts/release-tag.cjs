'use strict';
/**
 * Release tag rules shared by CI and the tests.
 *
 *   vX.Y.Z              final release
 *   vX.Y.Z-beta.N       pre-release (GitHub "pre-release"), N >= 1
 *   vX.Y.Z-rc.N         pre-release
 *
 * The version in package.json is the tag without the leading "v". Windows resources need a numeric
 * file version (X.Y.Z.0, components up to 65535); the full string goes to the product version.
 *
 * CLI: node scripts/release-tag.cjs <tag>
 *   exits 1 with a message when the tag is unsupported or differs from package.json;
 *   otherwise prints `version=...`, `prerelease=true|false` (suitable for $GITHUB_OUTPUT).
 */
const fs = require('node:fs');
const path = require('node:path');

const TAG_PATTERN = /^v(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-(beta|rc)\.([1-9]\d{0,4}))?$/;
const WINDOWS_MAX_COMPONENT = 65535;

/** Parses a tag; null for anything that is not a supported release tag. */
function parseReleaseTag(tag) {
  if (typeof tag !== 'string') return null;
  const match = TAG_PATTERN.exec(tag);
  if (!match) return null;
  const [major, minor, patch] = [match[1], match[2], match[3]].map(Number);
  if ([major, minor, patch].some((part) => part > WINDOWS_MAX_COMPONENT)) return null;
  const channel = match[4] ?? null;
  return {
    tag,
    version: tag.slice(1),
    /** Numeric part: the Windows FileVersion is `${core}.0`. */
    core: `${major}.${minor}.${patch}`,
    prerelease: channel !== null,
    channel,
  };
}

function main(argv) {
  const tag = argv[2];
  const release = parseReleaseTag(tag);
  if (!release) {
    console.error(`Unsupported tag ${tag}: use vX.Y.Z, vX.Y.Z-beta.N or vX.Y.Z-rc.N (N starts at 1).`);
    return 1;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  if (pkg.version !== release.version) {
    console.error(
      `Tag ${tag} does not match package.json version ${pkg.version}. Bump the version (npm version ${release.version} --no-git-tag-version), commit, and re-tag.`,
    );
    return 1;
  }
  console.log(`version=${release.version}`);
  console.log(`prerelease=${release.prerelease}`);
  return 0;
}

module.exports = { TAG_PATTERN, parseReleaseTag };
if (require.main === module) process.exitCode = main(process.argv);
