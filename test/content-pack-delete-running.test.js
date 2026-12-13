'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const root = path.join(__dirname, '..');
const rendererSource = readSplitSource(path.join(root, 'app.js'));
const mainSource = readSplitSource(path.join(root, 'src', 'main.js'));
const modsEngineSource = fs.readFileSync(path.join(root, 'src', 'core', 'mods-engine.js'), 'utf8');

test('installed pack state allows deleting only inactive packs while Minecraft runs', () => {
  const inventory = mainSource.slice(
    mainSource.indexOf('async function getInstalledDownloadableModrinthEntries('),
    mainSource.indexOf('\nasync function updateDownloadableModrinthProjects(')
  );
  assert.match(inventory, /currentlySelected = isContentPackSelected\(modContext\.gameDir, entry\.itemType, entry\.fileName\)/u);
  assert.match(inventory, /canDelete: !minecraftRunning \|\| !currentlySelected/u);
  assert.match(inventory, /minecraftRunning && currentlySelected/u);
});

test('backend permits content-pack removal while running but rechecks active selection', () => {
  const removeMethod = modsEngineSource.slice(
    modsEngineSource.indexOf('async function removeInstalledMod(modId)'),
    modsEngineSource.indexOf('\n  function getProjectDependencyIds(')
  );
  assert.match(removeMethod, /isDownloadableContentPack/u);
  assert.match(removeMethod, /isLocalContentPack/u);
  assert.match(removeMethod, /isMinecraftRunning\(\) && !isDownloadableContentPack && !isLocalContentPack/u);

  const downloadableRemoval = mainSource.slice(
    mainSource.indexOf('async function removeDownloadableModrinthEntry('),
    mainSource.indexOf('\nfunction findDownloadableModrinthFileBySha1(')
  );
  assert.match(downloadableRemoval, /isMinecraftMutationLocked\(\) && isContentPackSelected/u);
});

test('renderer keeps active packs locked and exposes deletion for inactive packs', () => {
  const renderMethod = rendererSource.slice(
    rendererSource.indexOf('renderMods()'),
    rendererSource.indexOf('\n  renderDatapacks(')
  );
  assert.match(renderMethod, /itemType === 'resourcepack' \|\| itemType === 'shader'/u);
  assert.match(renderMethod, /mod\.currentlySelected !== true/u);

  const removeMethod = rendererSource.slice(
    rendererSource.indexOf('async removeMod(modId, modName)'),
    rendererSource.indexOf('\n  async refreshMod(')
  );
  assert.match(removeMethod, /currentMod\?\.currentlySelected !== true/u);
});
