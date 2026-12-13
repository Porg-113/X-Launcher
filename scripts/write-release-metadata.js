'use strict';

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { sha512 } = require('../src/core/windows-security');

async function writeReleaseMetadata(directory = path.resolve(__dirname, '..', 'dist')) {
  const { version } = require('../package.json');
  require('./release-version').assertReleaseVersion(version);
  const name = `X-${version}.exe`;
  const installer = path.join(directory, name);
  const blockmap = `${installer}.blockmap`;
  if (!fs.existsSync(installer) || !fs.existsSync(blockmap)) throw new Error('Installer and blockmap are required to write release metadata.');
  const digest = await sha512(installer);
  const metadata = {
    version,
    files: [{ url: name, sha512: digest, size: fs.statSync(installer).size, blockMapSize: fs.statSync(blockmap).size }],
    path: name,
    sha512: digest,
    releaseDate: new Date().toISOString()
  };
  fs.writeFileSync(path.join(directory, 'latest.yml'), yaml.dump(metadata, { lineWidth: -1 }), 'utf8');
  await require('./build-prelaunch-payload').buildPrelaunchPayload(directory, version);
}

if (require.main === module) writeReleaseMetadata(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { writeReleaseMetadata };
