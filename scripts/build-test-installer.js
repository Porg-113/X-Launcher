'use strict';

const { prepareTestAssets } = require('./prepare-assets');

function testConfiguration() {
  // Compatibility alias for the normal unsigned installer build.
  return {
    forceCodeSigning: false,
    beforePack: prepareTestAssets,
    afterAllArtifactBuild: async () => [],
    publish: null,
    directories: { output: 'dist' },
    artifactName: 'X-${version}.${ext}',
    win: { signExecutable: false, verifyUpdateCodeSignature: false }
  };
}

if (require.main === module) {
  const { build, Platform } = require('electron-builder');
  const fs = require('node:fs');
  const path = require('node:path');
  const { sha512 } = require('../src/core/windows-security');
  const root = path.resolve(__dirname, '..');
  require('node:child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'clean-dist.ps1')], { stdio: 'inherit', windowsHide: true });
  console.log('Installer build. Ausgabe: dist.');
  build({ targets: Platform.WINDOWS.createTarget('nsis'), publish: 'never', config: testConfiguration() })
    .then(async () => {
      const { version } = require('../package.json');
      const installer = path.join(root, 'dist', `X-${version}.exe`);
      fs.writeFileSync(path.join(root, 'dist', 'local-build.json'), JSON.stringify({ version, installer: path.basename(installer), sha512: await sha512(installer), unsigned: true }, null, 2));
    })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { testConfiguration };
