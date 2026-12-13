'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const readSplitSource = require('./read-split-source');
const root = path.join(__dirname, '..');
const source = readSplitSource(path.join(root, 'app.js'));
const Launcher = new Function(source.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('startup requests Mods and Modrinth before either tab is visited', async () => {
  const previousDocument = global.document, previousWindow = global.window;
  global.document = { getElementById: () => null };
  global.window = { electronAPI: { getMinecraftPath: async () => 'minecraft' }, setTimeout() {} };
  try {
    const requested = [];
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      loadedSections: new Set(), ensureSectionDataLoaded: async (id) => { requested.push(id); },
      scheduleScrollFadeUpdate() {}, scheduleReactBitsMotionUpdate() {}
    });
    await launcher.loadGameData();
    assert.deepEqual(requested, ['packs', 'mods', 'modrinth']);
    assert.equal(launcher.startupDataReady, true);
  } finally { global.document = previousDocument; global.window = previousWindow; }
});

test('Play sends the launch request immediately without a profile-tab wait or repeat confirmation', async () => {
  const previousDocument = global.document, previousWindow = global.window;
  global.document = { getElementById: () => null };
  let launches = 0;
  global.window = { electronAPI: { launchMinecraft: async () => { launches++; return { success: false, error: 'probe' }; } } };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      user: { username: 'Player' }, loadedSections: new Set(), lowPerformanceMode: true,
      minecraftLaunchState: 'idle', minecraftHasLaunchedThisSession: true,
      getIncompatibleMods: () => [], canStartMinecraft: () => ({ allowed: true }),
      getSelectedVersionDisplayName: () => 'Minecraft',
      ensureSectionDataLoaded() { throw new Error('unexpected profile wait'); },
      showConfirm() { throw new Error('unexpected confirmation'); },
      setMinecraftLaunchState(state) { this.minecraftLaunchState = state; },
      showNotification() {}, updateModCompatibilityUI() {}, resetDashboardSkinLaunchExitAnimation() {}
    });
    const launch = launcher.launchMinecraft();
    assert.equal(launches, 1);
    await launch;
  } finally { global.document = previousDocument; global.window = previousWindow; }
});

test('Windows process polling is asynchronous and launch waits for a fresh duplicate-process check', () => {
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const start = main.indexOf('function getMinecraftRuntimeStatus('), end = main.indexOf('\nasync function startMinecraftProcess(', start);
  assert.match(main.slice(start, end), /spawn\('powershell\.exe'/);
  assert.doesNotMatch(main.slice(start, end), /execFileSync\('powershell\.exe'/);
  const launch = main.slice(main.indexOf("registerIpcHandler('launch-minecraft'"), main.indexOf('async function launchMinecraftOnce('));
  assert.match(launch, /await refreshMinecraftRuntimeStatus\(\)/);
  assert.match(launch, /minecraftLaunchReserved = true/);
  const preparation = main.slice(main.indexOf('async function launchMinecraftOnce('), main.indexOf('async function disableSuspectModsFromLaunchDiagnostics('));
  assert.doesNotMatch(preparation, /await updateDownloadableModrinthProjects\(\['resourcepack', 'shader'\]/);
  assert.match(main, /ensureStartupManagedModsCheck\(\{ silent: true \}\)/);
});
