'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const rendererSource = readSplitSource(path.join(__dirname, '..', 'app.js'));
const mainSource = readSplitSource(path.join(__dirname, '..', 'src', 'main.js'));

test('installed content changes refresh both Mods and Modrinth immediately', () => {
  const installStart = rendererSource.indexOf('async installModrinthMod(projectId)');
  const install = rendererSource.slice(
    installStart,
    rendererSource.indexOf('\n  rollbackOptimisticModrinthInstall(projectId)', installStart)
  );
  const remove = rendererSource.slice(
    rendererSource.indexOf('async removeMod(modId, modName)'),
    rendererSource.indexOf('async updateMod(modId, modName)')
  );
  const installedState = rendererSource.slice(
    rendererSource.indexOf('setInstalledModProjectIds(projectIds)'),
    rendererSource.indexOf('markModrinthProjectInstalled(projectId')
  );

  assert.match(install, /await this\.loadMods\(\{ skipManagedSync: true, force: true \}\)/u);
  assert.match(remove, /await this\.loadMods\(\{ skipManagedSync: true, force: true \}\)/u);
  assert.match(installedState, /installed: this\.installedModProjectIds\.has/u);
});

test('folder watcher bypasses the installed-content cache', () => {
  const watcher = rendererSource.slice(
    rendererSource.indexOf("if (typeof window.electronAPI?.onModFolderChanged === 'function')"),
    rendererSource.indexOf("document.getElementById('modrinth-search-btn')")
  );
  assert.match(watcher, /force: true/u);
});

test('cached Modrinth results recalculate installed state', () => {
  assert.match(mainSource, /async function refreshCachedModrinthInstalledState/u);
  assert.match(mainSource, /return refreshCachedModrinthInstalledState\(\{/u);
  assert.match(mainSource, /getInstalledDownloadableModrinthProjectIds\(projectType, modContext\)/u);
});
