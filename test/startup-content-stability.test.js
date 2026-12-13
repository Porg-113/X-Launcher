'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');
const Launcher = new Function(readSplitSource(path.join(__dirname, '..', 'app.js'))
  .replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('late profile metadata preserves the selected context and all warmed content requests', async () => {
  const previousWindow = global.window;
  global.window = { electronAPI: {
    getLauncherStatus: async () => ({ success: true, activePackId: 'different', selectedMinecraftVersion: 'different' }),
    getAvailableVersions: async () => ({ success: true, selectedVersionId: 'different', versions: [] }),
    getPacks: async () => ({ success: true, activePackId: 'different', packs: [] })
  } };
  try {
    const mods = [{ id: 'installed-mod' }], results = [{ projectId: 'search-result' }];
    const packs = { activePackId: 'preferred', packs: [{ id: 'preferred' }] };
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      packsConfig: packs, selectedVersionId: 'local-version', profileContextRequestId: 0,
      mods, modrinthResults: results, modrinthSearchRequestId: 7, modsLoadGeneration: 3,
      getActiveContextVersionId() { return this.selectedVersionId; },
      renderVersionOptions() {}, renderModrinthVersionFilter() {}, renderPacks() {}, updatePackContextUI() {},
      updateVersionStatus() {}, updateMinecraftStatus() {}, updateJavaStatus() {}, updateModsTabVisibility() {},
      updateModsCheckStatus() {}, updateModrinthSearchStatus() {}, renderModrinthResults() {}
    });
    await launcher.refreshPackContext({ metadataOnly: true, reloadSearch: false, reloadMods: false });
    assert.equal(launcher.packsConfig, packs);
    assert.equal(launcher.selectedVersionId, 'local-version');
    assert.equal(launcher.mods, mods);
    assert.equal(launcher.modrinthResults, results);
    assert.equal(launcher.modrinthSearchRequestId, 7);
    assert.equal(launcher.modsLoadGeneration, 3);
    assert.equal(launcher.profileContextRequestId, 0, 'metadata must not cancel an interactive profile refresh');
    assert.equal(launcher.launcherStatus.activePackId, 'preferred');
  } finally { global.window = previousWindow; }
});

test('failed Mods and Modrinth loads remain retryable rather than being marked as loaded', async () => {
  for (const section of ['mods', 'modrinth']) {
    let calls = 0;
    const load = async () => ++calls > 1;
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      loadedSections: new Set(['packs']), sectionLoadPromises: new Map(),
      loadMods: load, searchModrinthMods: load
    });
    await launcher.ensureSectionDataLoaded(section);
    assert.equal(launcher.loadedSections.has(section), false);
    await launcher.ensureSectionDataLoaded(section);
    assert.equal(launcher.loadedSections.has(section), true);
    await launcher.ensureSectionDataLoaded(section);
    assert.equal(calls, 2);
  }
});

test('performance-mode preparation preserves profiles and preloaded sections', () => {
  const loadedSections = new Set(['dashboard', 'packs', 'skins']);
  const packsConfig = { activePackId: 'preferred' };
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    loadedSections, packsConfig, startupDataReady: false,
    updateMinecraftStatus() {}, updateLaunchButtonAvailability() {}
  });
  launcher.prepareLowPerformanceStartup();
  assert.equal(launcher.loadedSections, loadedSections);
  assert.equal(launcher.packsConfig, packsConfig);
  assert.equal(launcher.startupDataReady, false);
});
