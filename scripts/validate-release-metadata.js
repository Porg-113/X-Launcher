'use strict';
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { sha512 } = require('../src/core/windows-security');

async function validateReleaseMetadata(directory, { requireInstaller = true } = {}) {
  const { version } = require('../package.json');
  const configurationFile = path.join(directory, 'win-unpacked/resources/app-update.yml');
  // Portable-only and unpacked builds do not generate an NSIS update feed.
  if (!requireInstaller && !fs.existsSync(configurationFile)) return;
  const config = yaml.load(fs.readFileSync(configurationFile, 'utf8'));
  if (!requireInstaller) return;
  const name = `X-${version}.exe`;
  const manifest = yaml.load(fs.readFileSync(path.join(directory, 'latest.yml'), 'utf8'));
  const installer = path.join(directory, name);
  const digest = await sha512(installer);
  const files = manifest.files;
  if (manifest.version !== version || manifest.path !== name || manifest.sha512 !== digest
      || !Array.isArray(files) || files.length !== 1 || files[0].url !== name
      || files[0].sha512 !== digest || files[0].size !== fs.statSync(installer).size
      || manifest.packages || files[0].isAdminRightsRequired) {
    throw new Error('Release metadata must describe exactly the per-user installer, its version, size and SHA-512.');
  }
  if (!fs.statSync(`${installer}.blockmap`).size) throw new Error('Installer blockmap missing or empty.');
  const prelaunch = JSON.parse(fs.readFileSync(path.join(directory, 'prelaunch.json'), 'utf8'));
  const payload = path.join(directory, `X-${version}-app.zip`);
  if (prelaunch.schema !== 1 || prelaunch.version !== version || prelaunch.size !== fs.statSync(payload).size || prelaunch.sha512 !== await sha512(payload)) {
    throw new Error('Rust prelaunch update payload metadata or checksum mismatch.');
  }
}
if (require.main === module) validateReleaseMetadata(process.argv[2], { requireInstaller: process.argv[3] !== '--application-only' })
  .catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { validateReleaseMetadata };
