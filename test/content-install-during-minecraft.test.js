'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const root = path.join(__dirname, '..');
const rendererSource = readSplitSource(path.join(root, 'app.js'));
const mainSource = readSplitSource(path.join(root, 'src', 'main.js'));
const modsEngineSource = require('node:fs').readFileSync(path.join(root, 'src', 'core', 'mods-engine.js'), 'utf8');

test('resource packs and shaders bypass only the Minecraft install lock', () => {
  const installMethod = modsEngineSource.slice(
    modsEngineSource.indexOf('async function installModrinthMod(projectReference, target = {})'),
    modsEngineSource.indexOf('\n  async function removeInstalledMod(')
  );

  assert.match(installMethod, /const type = projectType\(projectReference\);/u);
  assert.match(installMethod, /type === 'resourcepack' \|\| type === 'shader'/u);
  assert.match(installMethod, /isMinecraftRunning\(\) && !canInstallWhileMinecraftRuns/u);
});

test('datapack installation remains available while Minecraft is running', () => {
  for (const [methodName, nextMethodMarker] of [
    ['installModrinthDatapack', '\nasync function getModrinthDatapackWorlds'],
    ['createWorldWithDatapack', '\nasync function installDatapack'],
    ['installDatapack', '\nfunction removeDatapack']
  ]) {
    const method = mainSource.slice(
      mainSource.indexOf(`async function ${methodName}`),
      mainSource.indexOf(nextMethodMarker)
    );
    assert.ok(method.length > 0, `${methodName} was not found`);
    assert.doesNotMatch(method, /isMinecraftMutationLocked/u);
  }

  const removeMethod = mainSource.slice(
    mainSource.indexOf('function removeDatapack('),
    mainSource.indexOf('\nfunction openContentFolder(')
  );
  assert.match(removeMethod, /isMinecraftMutationLocked/u);
});

test('mods and modpacks render a lock icon instead of an install label while Minecraft runs', () => {
  const renderMethod = rendererSource.slice(
    rendererSource.indexOf('renderModrinthResults(options = {})'),
    rendererSource.indexOf('\n  observeModrinthImages(')
  );

  assert.match(renderMethod, /this\.minecraftLaunchState !== 'idle'[\s\S]*typeConfig\.value === 'mod'[\s\S]*typeConfig\.value === 'modpack'/u);
  assert.match(renderMethod, /class="modrinth-install-lock-icon"/u);
  assert.match(renderMethod, /isInstalled \|\| isWrongVersion \|\| isInstallLocked \|\| curseForgeTypeUnsupported \? 'disabled' : ''/u);
  assert.match(rendererSource, /this\.renderModrinthResults\(\{ force: true \}\);/u);
});
