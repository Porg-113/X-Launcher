'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = function prepareAssets(context) {
  return prepareTestAssets();
};

function prepareTestAssets() {
  require('./release-version').assertReleaseVersion(require('../package.json').version);
  require('./build-renderer')();
  require('./sync-performance-assets')();
  const publicModOutput = path.join(__dirname, '..', 'build', 'public-mods');
  execFileSync(process.execPath, [
    path.join(__dirname, 'build-x-launcher-menu-mod.js'),
    '--public-release',
    '26.2',
    '26.3',
    '26.4'
  ], {
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, X_LAUNCHER_MOD_OUTPUT_DIR: publicModOutput }
  });
  execFileSync(process.execPath, [path.join(__dirname, 'build-native-loader.js')], {
    stdio: 'inherit', windowsHide: true
  });
};

module.exports.prepareTestAssets = prepareTestAssets;
