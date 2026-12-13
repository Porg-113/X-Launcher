'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const readSplitSource = require('./read-split-source');

test('profile controls show the requested version before IPC resolves and revert on failure', async () => {
  const source = readSplitSource(path.join(__dirname, '..', 'app.js'));
  const start = source.indexOf('  async changeActiveProfileVersion(');
  const end = source.indexOf('\n  updateModsTabVisibility(', start);
  const snapshots = [];
  let finish;
  const context = {
    document: { getElementById: () => null }, console,
    window: { electronAPI: { setSelectedVersion: () => new Promise(resolve => { finish = resolve; }) } }
  };
  const launcher = vm.runInNewContext(`new (class { ${source.slice(start, end)} })()`, context);
  Object.assign(launcher, {
    selectedVersionId: 'fabric-loader-0.20.1-26.4', getActiveContextVersionId() { return this.selectedVersionId; },
    renderPacks() { snapshots.push(this.pendingProfileVersionId || this.selectedVersionId); },
    renderModsProfileVersionSelect() {}, renderVersionOptions() {}, showNotification() {}
  });
  const result = launcher.changeActiveProfileVersion('fabric-loader-0.20.1-26.3');
  assert.equal(snapshots[0], 'fabric-loader-0.20.1-26.3');
  assert.equal(launcher.selectedVersionId, 'fabric-loader-0.20.1-26.4');
  finish({ success: false, error: 'Test rejection' });
  await result;
  assert.equal(snapshots.at(-1), 'fabric-loader-0.20.1-26.4');
});

test('a cached profile list always reports the newly saved standard version', () => {
  const source = readSplitSource(path.join(__dirname, '..', 'src/main.js'));
  const start = source.indexOf('function getPacksConfig()');
  const end = source.indexOf('\nasync function createPack(', start);
  let selected = 'fabric-loader-0.20.1-26.4';
  let profileReads = 0;
  const getConfig = vm.runInNewContext(`let packsConfigCache; ${source.slice(start, end)}; getPacksConfig`, {
    getSelectedVersionId: () => selected,
    readPacksState: () => { profileReads++; return { activePackId: '', packs: [] }; }
  });
  const earlier = getConfig();
  selected = 'fabric-loader-0.20.1-26.3';
  assert.equal(getConfig().standardVersionId, selected);
  assert.equal(profileReads, 1);
  assert.equal(earlier.standardVersionId, 'fabric-loader-0.20.1-26.4');
});

test('committed profile versions survive a delayed version-catalog response', async () => {
  const source = readSplitSource(path.join(__dirname, '..', 'app.js'));
  const method = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const old = 'fabric-loader-0.20.1-26.4';
  const selected = 'fabric-loader-0.20.1-26.3';
  const saved = { success: true, activePackId: '', standardVersionId: selected, packs: [] };
  let finishCatalog;
  const displayed = [];
  const context = { document: { getElementById: () => null }, console,
    window: { electronAPI: {
      setSelectedVersion: async () => ({ success: true, selectedVersionId: selected, profileConfig: saved }),
      getAvailableVersions: () => new Promise(resolve => { finishCatalog = resolve; })
    } } };
  const change = method('  async changeActiveProfileVersion(', '\n  updateModsTabVisibility(');
  const loadVersions = method('  async loadAvailableVersions(', '\n  renderVersionOptions(');
  const launcher = vm.runInNewContext(`new (class { ${change} ${loadVersions} })()`, context);
  Object.assign(launcher, {
    selectedVersionId: old, profileContextRequestId: 0,
    getActiveContextVersionId() { return this.selectedVersionId; }, getActivePack: () => null,
    renderPacks() { displayed.push(this.pendingProfileVersionId || this.selectedVersionId); },
    async refreshPackContext(options) { assert.equal(options.profileSnapshot, saved); },
    async loadMods() {}, updateModsTabVisibility() {}, getVersionDisplayName: id => id,
    renderModsProfileVersionSelect() {}, renderVersionOptions() {}, showNotification() {},
    renderModrinthVersionFilter() {}, updateVersionStatus() {}, updatePackContextUI() {}, updateModrinthSearchStatus() {}
  });
  const catalog = launcher.loadAvailableVersions();
  await launcher.changeActiveProfileVersion(selected);
  finishCatalog({ success: true, selectedVersionId: old, versions: [{ id: old }] });
  await catalog;
  assert.equal(launcher.selectedVersionId, selected);
  assert.ok(displayed.length > 1 && displayed.every(version => version === selected));
});

test('startup recovery cannot replace a different saved profile version', async () => {
  const source = readSplitSource(path.join(__dirname, '..', 'src/main.js'));
  const start = source.indexOf('async function resumeInterruptedModOperations(');
  const end = source.indexOf('\nasync function ensureStandardLauncherUpdatedForLaunch(', start);
  const saved = 'fabric-loader-0.20.1-26.3';
  const outdated = 'fabric-loader-0.20.1-26.4';
  const recover = vm.runInNewContext(`${source.slice(start, end)}; resumeInterruptedModOperations`, {
    getSelectedVersionId: () => saved,
    readPacksState: () => ({ packs: [{ id: 'example', versionId: saved }] }),
    MODS_ENGINE: { async resumeIncompleteOperations({ shouldResume }) {
      assert.equal(shouldResume({ Operation: 'VersionChange', TargetVersionId: outdated }, { versionId: outdated }), false);
      assert.equal(shouldResume({ Operation: 'VersionChange-Apply', VersionId: outdated }, { packId: 'example', versionId: outdated }), false);
      assert.equal(shouldResume({ Operation: 'VersionChange', TargetVersionId: saved }, { packId: 'example', versionId: saved }), true);
      return [];
    } }
  });
  await recover();
});

test('automatic replacements use the version-change profile lock during download and installation', async () => {
  const source = readSplitSource(path.join(__dirname, '..', 'src/main.js'));
  const start = source.indexOf('const versionChangeJobs = new Map()');
  const end = source.indexOf('\nasync function chooseFabricVersionForSwitch(', start);
  const profile = { packId: 'switching', stateFile: 'switching.json', versionId: '26.4' };
  const candidates = [{ projectId: 'example' }];
  const events = [];
  const schedule = vm.runInNewContext(`${source.slice(start, end)}; scheduleVersionChangeDownloads`, {
    readPacksState: () => ({ packs: [{ id: profile.packId, versionId: profile.versionId }] }),
    isMinecraftMutationLocked: ({ modContext }) => { assert.equal(modContext, profile); return false; },
    sendActiveModFolderChanged: () => events.push('changed'),
    logger: { warn: (_message, error) => events.push(error) }, serializeError: error => error,
    MODS_ENGINE: {
      async runOperation(name, modContext, work) {
        assert.equal(name, 'VersionChange-Apply');
        assert.equal(modContext, profile);
        events.push('locked');
        await work({});
        events.push('released');
      },
      async downloadVersionChangeMods(modContext, requested, isCurrent) {
        assert.equal(modContext, profile);
        assert.equal(requested, candidates);
        assert.equal(isCurrent(), true);
        events.push('downloaded');
        return candidates;
      },
      async applyCachedVersionChange(modContext, { downloads }) {
        assert.equal(modContext, profile);
        assert.equal(downloads, candidates);
        events.push('installed');
      }
    }
  });
  schedule(profile, candidates);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['locked', 'downloaded', 'installed', 'changed', 'released']);
});
