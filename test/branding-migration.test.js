'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.join(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');

test('application and installer use the X Launcher brand while preserving upgrade identity', () => {
  const packageJson = JSON.parse(read('package.json'));
  const installerScript = read('scripts/installer.nsh');

  assert.equal(packageJson.name, 'x-launcher');
  assert.equal(packageJson.version, JSON.parse(read('package-lock.json')).version);
  assert.equal(packageJson.build.productName, 'X Launcher');
  assert.equal(packageJson.build.artifactName, 'X-${version}.${ext}');
  assert.equal(packageJson.build.nsis.shortcutName, 'X Launcher');
  assert.equal(packageJson.build.nsis.include, 'scripts/installer.nsh');
  assert.equal(packageJson.build.nsis.oneClick, false);
  assert.equal(packageJson.build.nsis.perMachine, false);
  assert.equal(packageJson.build.nsis.allowElevation, false);
  assert.equal(packageJson.build.nsis.allowToChangeInstallationDirectory, false);
  assert.equal(packageJson.build.win.requestedExecutionLevel, 'asInvoker');
  assert.match(installerScript, /!macro customInstallMode[\s\S]*?StrCpy \$isForceCurrentInstall "1"/u);
  assert.doesNotMatch(installerScript, /!macro customCheckAppRunning/u, 'the default NSIS running-app handler must handle open launcher processes');
  assert.equal(packageJson.build.appId, 'com.x.launcher.app', 'the legacy app ID is required for in-place upgrades');
  assert.match(installerScript, /Delete "\$DESKTOP\\X Client\.lnk"/u);
  assert.match(installerScript, /Delete "\$SMPROGRAMS\\X Client\.lnk"/u);
});

test('launcher UI uses the X Launcher brand', () => {
  const launcherHtml = read('index.html');
  assert.match(launcherHtml, /<title>X Launcher<\/title>/u);
  assert.doesNotMatch(launcherHtml, /X Client/u);
});
