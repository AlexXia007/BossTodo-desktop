'use strict';
const fs = require('node:fs');
const semver = require('semver');

const channels = ['alpha', 'beta', 'rc'];
function nextVersion(previous, mode, requested) {
  if (!semver.valid(previous)) throw new Error('Previous version must be valid SemVer.');
  if (!['prerelease', 'stable'].includes(mode)) throw new Error('Mode must be prerelease or stable.');
  if (mode === 'stable') return semver.prerelease(previous) === null ? semver.inc(previous, 'patch') : semver.inc(previous, 'release');
  if (!channels.includes(requested)) throw new Error('Prerelease channel must be alpha, beta, or rc.');
  const currentChannel = semver.prerelease(previous)?.[0];
  if (channels.includes(currentChannel) && channels.indexOf(requested) < channels.indexOf(currentChannel)) {
    throw new Error('Prerelease channels cannot move backwards.');
  }
  let next = semver.inc(previous, 'prerelease', requested);
  if (next && next.endsWith(`-${requested}.0`)) next = next.replace(new RegExp(`-${requested}\\.0$`), `-${requested}.1`);
  return next;
}

if (require.main === module) {
  const [mode, requested] = process.argv.slice(2);
  if (!['prerelease', 'stable'].includes(mode) || (mode === 'prerelease' && !requested)) {
    console.error('Usage: node scripts/bump-release-version.cjs prerelease <alpha|beta|rc> | stable');
    process.exit(2);
  }
  const manifestPath = 'package.json';
  const lockPath = 'package-lock.json';
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const previous = manifest.version;
  if (!semver.valid(previous) || lock.version !== previous || lock.packages?.['']?.version !== previous) {
    throw new Error('package.json and both package-lock root versions must match valid SemVer before bumping.');
  }
  const next = nextVersion(previous, mode, requested);
  if (!next || !semver.gt(next, previous)) throw new Error('Calculated package version did not increase.');
  manifest.version = next;
  lock.version = next;
  lock.packages[''].version = next;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ previous, next, mode, packageAndLockUpdated: true }));
}

module.exports = { nextVersion };
