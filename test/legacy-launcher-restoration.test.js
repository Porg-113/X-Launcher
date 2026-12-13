'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const readSplitSource = require('./read-split-source');

const projectRoot = path.join(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');
const currentMain = readSplitSource(path.join(projectRoot, 'src', 'main.js'));
const renderer = readSplitSource(path.join(projectRoot, 'app.js'));

function extractSetEntries(source, name) {
  const match = source.match(new RegExp(`(?:const|let) ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`, 'u'));
  assert.ok(match, `${name} must exist`);
  return match[1]
    .split(',')
    .map((entry) => entry.replace(/\/\/.*$/u, '').trim())
    .filter(Boolean);
}

test('hidden and required project catalogues stay intact', () => {
  for (const name of [
    'REQUIRED_MANAGED_PROJECT_IDS',
    'HIDDEN_MODS_TAB_PROJECT_IDS',
    'HIDDEN_MODS_TAB_PROJECT_SLUGS',
    'REQUIRED_MANUAL_MOD_FILE_PREFIXES'
  ]) {
    assert.ok(extractSetEntries(currentMain, name).length > 0, name);
  }
});

test('Searchables and Text Placeholder API are hidden while Voicechat Names stays visible', () => {
  const hiddenProjectIds = extractSetEntries(currentMain, 'HIDDEN_MODS_TAB_PROJECT_IDS');
  const hiddenSlugs = extractSetEntries(currentMain, 'HIDDEN_MODS_TAB_PROJECT_SLUGS');

  for (const projectId of [
    'SEARCHABLES_PROJECT_ID',
    'TEXT_PLACEHOLDER_API_PROJECT_ID'
  ]) {
    assert.ok(hiddenProjectIds.includes(projectId), `${projectId} must be hidden`);
  }
  for (const slug of ['searchables', 'placeholder-api']) {
    assert.ok(hiddenSlugs.includes(`'${slug}'`), `${slug} must be hidden`);
  }
  assert.match(read(path.join('src', 'core', 'mods-engine.js')), /Voice Chat Names should never be hidden/u);
});

test('Fabric dependencies are resolved by the central mod engine before launch', () => {
  const start = currentMain.indexOf('async function prepareMinecraftModsForLaunch');
  const preflight = currentMain.slice(start, currentMain.indexOf('async function preloadMinecraftLaunch', start));
  const launchStart = currentMain.indexOf('async function launchMinecraftOnce');
  const launch = currentMain.slice(
    launchStart,
    currentMain.indexOf('function repairKnownBrokenModConfigs', launchStart)
  );
  assert.match(launch, /prepareMinecraftModsForLaunch\(selectedVersionId, modContext, profileId\)/u);
  assert.match(preflight, /MODS_ENGINE\.syncManagedModsForVersion/u);
  assert.match(preflight, /assertLaunchRequiredModsSynced/u);
});

test('known Minecraft mod conflicts are resolved by the engine preflight', () => {
  const engine = read(path.join('src', 'core', 'mods-engine.js'));
  assert.match(engine, /async function reinstallIncompatibleMods\(/u);
  assert.match(engine, /await reinstallIncompatibleMods\(modContext, minecraftVersion, state, warnings/u);
  assert.match(engine, /Voice Chat Names 1\.0\.0/u);
});

test('incompatible hidden mods are retried at every launcher start', () => {
  const engine = read(path.join('src', 'core', 'mods-engine.js'));
  assert.match(engine, /markPendingHiddenMod\(state, projectId, modContext\?\.minecraftVersion, reason, modContext\)/u);
  assert.match(engine, /async function retryPendingHiddenMods\(/u);
  assert.match(currentMain, /MODS_ENGINE\.retryPendingHiddenMods\(modContext\.versionId/u);
});

test('the Update all button precedes the profile version picker and runs the managed mod refresh', () => {
  const preload = read(path.join('src', 'preload.js'));
  const html = read('index.html');

  assert.match(html, /<button id="update-all-btn"[^>]*data-launcher-action="update-all-mods"[^>]*>Update all<\/button>\s*<select id="mods-profile-version-select"/u);
  assert.doesNotMatch(html, /id="install-mods-btn"/u);
  assert.doesNotMatch(html, /id="mods-clean-btn"|data-launcher-action="clean-mods"/u);
  assert.match(renderer, /class="installed-mod-compatible-download"[\s\S]*?data-mod-action="install-compatible"/u);
  assert.match(read('styles.css'), /\.mod-item\.is-incompatible/u);
  assert.match(preload, /updateAllMods: \(\) => ipcRenderer\.invoke\('update-all-mods'\)/u);
  assert.match(renderer, /async updateAllMods\(\)[\s\S]*?window\.electronAPI\.updateAllMods\(\)/u);
  const refresh = currentMain.slice(
    currentMain.indexOf('async function refreshAllManagedMods'),
    currentMain.indexOf('async function cleanManagedProfileContent')
  );
  assert.match(refresh, /refreshAll: true,[\s\S]*?refreshDisabledProjects: true/u);
  assert.match(refresh, /preserveManualDisables: true/u);
  assert.doesNotMatch(refresh, /removeInstalledMod\(/u);
  assert.match(currentMain, /registerIpcHandler\('update-all-mods'[\s\S]*?refreshAllManagedMods\(\)/u);
});

test('Update all is hidden at zero and shows only the active profile’s update count', async () => {
  const start = renderer.indexOf('  getModUpdateContextKey() {');
  const end = renderer.indexOf('\n  getRemovableIncompatibleMods()', start);
  const button = {};
  const pending = [];
  const context = {
    document: { getElementById: () => button },
    window: { electronAPI: { getModUpdateStatus: () => new Promise(resolve => pending.push(resolve)) } }
  };
  const launcher = vm.runInNewContext(`new (class { ${renderer.slice(start, end)} })()`, context);
  let profileId = 'old-pack';
  Object.assign(launcher, {
    activeSectionId: 'mods', minecraftLaunchState: 'idle', installedContentSnapshotSignature: 'mods',
    isProfileModOperationActive: () => false,
    getActivePack: () => ({ id: profileId }), getActiveContextVersionId: () => '26.4'
  });
  launcher.updateAllModsButtonState();
  assert.equal(button.hidden, true);
  const oldCheck = launcher.refreshAvailableModUpdates();
  profileId = 'new-pack';
  const newCheck = launcher.refreshAvailableModUpdates();
  pending[1]({ success: true, profileId, versionId: '26.4', count: 2 });
  await newCheck;
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, 'Update all 2');
  pending[0]({ success: true, profileId: 'old-pack', versionId: '26.4', count: 5 });
  await oldCheck;
  assert.equal(button.textContent, 'Update all 2');
  const checkAfterUpdating = launcher.refreshAvailableModUpdates({ force: true });
  pending[2]({ success: true, profileId, versionId: '26.4', count: 0 });
  await checkAfterUpdating;
  assert.equal(button.hidden, true);
});

test('Update all keeps the pending count when there are no compatible builds to install', async () => {
  const start = currentMain.indexOf('async function refreshAllManagedMods()');
  const end = currentMain.indexOf('\nasync function cleanManagedProfileContent()', start);
  const modContext = { loader: 'fabric', versionId: '26.4', stateFile: 'profile.json' };
  const update = vm.runInNewContext(`${currentMain.slice(start, end)}\nrefreshAllManagedMods`, {
    isMinecraftMutationLocked: () => false,
    uniqueStrings: entries => entries,
    getActiveModContext: () => modContext,
    MODS_ENGINE: {
      runOperation: (_name, _context, work) => work({}),
      getManagedModUpdateStatus: async () => ({ pendingCount: 2, candidates: [] }),
      syncManagedModsForVersion: () => assert.fail('No compatible builds should be installed')
    }
  });
  const result = await update();
  assert.equal(result.updated, 0);
  assert.equal(result.remainingUpdates, 2);
});

test('a profile mod install blocks only that profile’s Play action', () => {
  const start = renderer.indexOf('  isProfileModOperationActive(');
  const end = renderer.indexOf('\n  updateLaunchButtonAvailability()', start);
  const launcher = vm.runInNewContext(`new (class { ${renderer.slice(start, end)} })()`);
  Object.assign(launcher, {
    getActivePack: () => ({ id: 'profile-a' }), getIncompatibleMods: () => [],
    minecraftLaunchState: 'idle', modOperationState: 'idle', pendingModOperationIds: new Set(),
    modOperationProfileIds: new Set(['profile-b'])
  });
  assert.equal(launcher.canStartMinecraft().allowed, true);
  assert.equal(launcher.canStartMinecraft({ profileId: 'profile-b', allowRunningInstances: true }).allowed, false);
  launcher.modOperationProfileIds.add('profile-a');
  assert.equal(launcher.canStartMinecraft().allowed, false);
  assert.equal(launcher.canStartMinecraft({ profileId: '', allowRunningInstances: true }).allowed, true);
  const launch = currentMain.slice(currentMain.indexOf("registerIpcHandler('launch-minecraft'"),
    currentMain.indexOf('async function launchMinecraftOnce'));
  assert.match(launch, /getOperationConflict\(modContext\)[\s\S]*?minecraftLaunchReservations\.set/u);
});

test('hidden mods are listed only in the Hidden tab, even when disabled', () => {
  const start = renderer.indexOf('const visibleMods = this.mods.filter');
  const end = renderer.indexOf('const renderSignature', start);
  const filter = vm.runInNewContext(`(function(viewConfig) { ${renderer.slice(start, end)} return visibleMods; })`);
  const mods = [
    { id: 'hidden-active', enabled: true, hiddenInModsTab: true },
    { id: 'hidden-disabled', enabled: false, hiddenInModsTab: true },
    { id: 'normal-disabled', enabled: false },
    { id: 'resource', itemType: 'resourcepack' }
  ];
  assert.deepEqual(filter.call({ mods }, { value: 'mod' }).map(mod => mod.id), ['normal-disabled']);
  assert.deepEqual(filter.call({ mods }, { value: 'hidden' }).map(mod => mod.id), ['hidden-active', 'hidden-disabled']);
});

test('launcher appearance is dark-only and no light-mode control is exposed', () => {
  const html = read('index.html');
  assert.doesNotMatch(html, /appearance-mode-toggle|appearance-mode-status|Hellmodus/u);
  assert.match(renderer, /normalizeAppearanceMode\(value\) \{\s*return 'dark';/u);
  assert.match(renderer, /classList\.remove\('theme-light', 'theme-system'\)/u);
  assert.match(currentMain, /function normalizeAppearanceMode\(appearanceMode\) \{\s*return 'dark';/u);
  assert.match(currentMain, /appearanceMode: 'dark'/u);
});

test('remote admin player lookup stays removed after backend retirement', () => {
  assert.doesNotMatch(renderer, /lookupAdminPlayerServer|normalizeAdminPlayerStatus/);
  assert.doesNotMatch(read('index.html'), /id="admin-server-lookup-username"/);
});

test('profiles retain the legacy 1.8 floor while standard support stays independent', () => {
  assert.match(currentMain, /const STANDARD_MIN_MINECRAFT_VERSION = SUPPORTED_MINECRAFT_VERSIONS\[0\];/u);
  assert.match(currentMain, /const PROFILE_MIN_MINECRAFT_VERSION = '1\.8';/u);
  assert.match(currentMain, /profileMinimumMinecraftVersion: PROFILE_MIN_MINECRAFT_VERSION/u);
  assert.match(currentMain, /compareMinecraftVersionNames\(minecraftVersion, PROFILE_MIN_MINECRAFT_VERSION\) >= 0/u);
});

test('version discovery never commits a newer Minecraft or loader selection', () => {
  const availableVersionsFunction = currentMain.slice(
    currentMain.indexOf('async function getAvailableVersions()'),
    currentMain.indexOf('async function downloadVersion(')
  );
  const startupCheckFunction = currentMain.slice(
    currentMain.indexOf('async function checkStandardLauncherUpdates('),
    currentMain.indexOf('async function syncPackManagedModsForStartup(')
  );

  assert.match(availableVersionsFunction, /const selectedVersionId = configuredVersionId;/u);
  assert.doesNotMatch(availableVersionsFunction, /persist(?:Effective|Standard|Pack)SelectedVersionId\(/u);
  assert.match(startupCheckFunction, /changed: false/u);
  assert.doesNotMatch(startupCheckFunction, /persist(?:Effective|Standard|Pack)SelectedVersionId\(/u);
  assert.match(currentMain, /ensureStandardLauncherUpdatedForLaunch\(\)[\s\S]*?return null;/u);
});
