'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const readSplitSource = require('./read-split-source');
const root = path.join(__dirname, '..');
const renderer = readSplitSource(path.join(root, 'app.js'));
const main = readSplitSource(path.join(root, 'src/main.js'));
const Launcher = new Function(renderer.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('profile creation is available before online metadata and preserves a user-selected version', () => {
  const previousDocument = global.document;
  const select = { value: '', appendChild(option) { this.options.push(option); }, options: [],
    set innerHTML(value) { this.options = []; } };
  const button = {};
  global.document = { getElementById: id => ({ 'pack-version-select': select, 'create-pack-btn': button })[id],
    createElement: () => ({}) };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      selectedVersionId: 'fabric-loader-0.20.1-26.3', availableVersions: [],
      getStandardAvailableVersions: () => [], updatePackModChoiceAvailability() {}
    });
    launcher.renderPacks();
    assert.equal(button.disabled, false);
    assert.equal(select.options.find(option => option.selected)?.value, launcher.selectedVersionId);
    select.value = 'fabric-loader-0.19.5-1.20.1';
    launcher.availableVersions = [{ id: select.value }];
    launcher.renderPacks();
    assert.equal(select.options.find(option => option.selected)?.value, select.value);
    launcher.pendingProfileCreations = new Set([launcher.getProfileCreationKey()]);
    launcher.renderPacks();
    assert.equal(button.disabled, true);
  } finally { global.document = previousDocument; }
});

test('creating a profile submits once and finishes without waiting for another online scan', async () => {
  const previousWindow = global.window, previousDocument = global.document;
  const controls = { 'pack-name-input': { value: 'My profile' },
    'pack-version-select': { value: '26.3' }, 'create-pack-btn': {} };
  let finish, requests = 0, refreshOptions, hidden = false;
  global.document = { getElementById: id => controls[id] };
  global.window = { electronAPI: { createPack: () => { requests++; return new Promise(resolve => { finish = resolve; }); } } };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      showLoading() { throw new Error('Profile creation must not open a loading screen'); }, showNotification() {}, hideLoading() { hidden = true; },
      async refreshPackContext(options) { refreshOptions = options; }
    });
    const pending = launcher.createPack();
    await launcher.createPack();
    assert.equal(requests, 1);
    assert.equal(controls['create-pack-btn'].disabled, true);
    finish({ success: true });
    await pending;
    assert.equal(refreshOptions.localOnly, true);
    assert.equal(hidden, false, 'background work does not close another operationâ€™s loader');
    assert.equal(controls['create-pack-btn'].disabled, false);
    assert.equal(launcher.profileCreationPending, false);
  } finally { global.window = previousWindow; global.document = previousDocument; }
});

test('profile versions become available while the runtime status request is still pending', async () => {
  const previousWindow = global.window;
  let statusReady, rendered = 0;
  global.window = { electronAPI: {
    getLauncherStatus: () => new Promise(resolve => { statusReady = resolve; }),
    getAvailableVersions: async () => ({ success: true, versions: [{ id: '26.3' }] }),
    getPacks: async () => ({ success: true, packs: [] })
  } };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      profileContextRequestId: 0, getActivePack: () => null, getActiveContextVersionId: () => '26.3',
      renderPacks() { rendered++; }, renderVersionOptions() {}, renderModrinthVersionFilter() {},
      updatePackContextUI() {}, updateVersionStatus() {}, updateMinecraftStatus() {}, updateJavaStatus() {},
      updateModsTabVisibility() {}, updateModsCheckStatus() {}, updateModrinthSearchStatus() {}, renderModrinthResults() {}
    });
    const pending = launcher.refreshPackContext({ metadataOnly: true, reloadMods: false, reloadSearch: false });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rendered, 1);
    assert.equal(launcher.availableVersions[0].id, '26.3');
    statusReady({ success: true });
    await pending;
  } finally { global.window = previousWindow; }
});

function updaterHarness() {
  const updater = new EventEmitter(), timers = [], installations = [], states = [];
  const config = { automaticUpdatesEnabled: true };
  let migrationActive = false;
  const context = vm.createContext({
    path, fs: { existsSync: () => true, readFileSync: () => 'provider: github\nowner: Porg-113\nrepo: X-Launcher\n' },
    require: () => ({ session: { fromPartition: () => ({ webRequest: { onBeforeRequest() {} } }) } }), process: { platform: 'win32', resourcesPath: '/resources', env: {} }, app: { isPackaged: true, getVersion: () => '1.5.3', quit: () => installations.push(['quit']) },
    mainWindow: { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (_channel, state) => states.push(state) } },
    launcherAppUpdateSetupDone: false, launcherAppUpdateCheckPromise: null, launcherAppUpdateReady: false,
    launcherAppUpdateInfo: null, launcherAppUpdateInstalling: false, launcherAppUpdateState: null, launcherAppUpdateTimer: null,
    WINDOWS_SECURITY: { ...require('../src/core/windows-security'), verifyUpdateFile: async () => ({ sha512: 'verified-hash' }) },
    UPDATE_RECOVERY: { prepare: async () => ({ rollbackAvailable: true }), startSupervisor: async () => {}, isFailedVersion: () => false },
    autoUpdater: updater, readLauncherConfig: () => config,
    logger: { info() {}, warn() {}, error() {} }, serializeError: error => ({ message: error.message }),
    MODS_ENGINE: { isVersionChangeActive: () => migrationActive },
    setTimeout(callback, delay) { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cancelled = true; }, setImmediate: callback => callback()
  });
  updater.configOnDisk = { value: Promise.resolve({ provider: 'github', owner: 'Porg-113', repo: 'X-Launcher',  }) };
  updater.installerPath = '/cache/update.exe';
  updater.quitAndInstall = (...args) => installations.push(args);
  vm.runInContext(main.slice(main.indexOf('function sendLauncherAppUpdateState('), main.indexOf('function createWindow()')), context);
  return { updater, context, timers, installations, states, config, setMigrationActive(value) { migrationActive = value; } };
}

test('Rust prelaunch mode never initializes Electron downloads or schedules another check', async () => {
  const h = updaterHarness();
  h.context.process.env.X_LAUNCHER_RUST_PRELAUNCH = '1';
  let checks = 0;
  h.updater.checkForUpdates = () => { checks++; };
  h.context.setupLauncherAppAutoUpdater();
  h.context.scheduleLauncherAppUpdateCheck(0);
  const result = await h.context.checkLauncherAppUpdates({ manual: true });
  assert.equal(result.skipped, true);
  assert.equal(checks, 0);
  assert.equal(h.timers.length, 0);
  assert.equal(h.updater.eventNames().length, 0);
});

test('the standard-mods choice survives saving and reopening a profile', () => {
  let saved;
  const context = vm.createContext({
    path, PACKS_DIR: '/profiles', packsConfigCache: null,
    normalizePackName: name => name, sanitizePathSegment: name => name, ensurePacksState() {},
    ROBUSTNESS: { writeJsonFileAtomic: (_file, state) => { saved = state; } }, PACKS_STATE_FILE: '/packs.json'
  });
  vm.runInContext(main.slice(main.indexOf('function normalizePacksState('), main.indexOf('function getOfficialLauncherProfilesPath(')), context);
  context.writePacksState({ activePackId: 'mine', packs: [{ id: 'mine', name: 'Mine', versionId: '26.3', installStandardMods: true }] });
  assert.equal(saved.packs[0].installStandardMods, true);
  assert.equal(context.normalizePacksState(saved).packs[0].installStandardMods, true);
});

test('manual update checks initialize listeners, share requests and retry a failed check', async () => {
  const h = updaterHarness();
  let checks = 0, finish;
  h.updater.checkForUpdates = () => { checks++; return new Promise(resolve => { finish = resolve; }); };
  const first = h.context.checkLauncherAppUpdates({ manual: true });
  const second = h.context.checkLauncherAppUpdates({ manual: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1);
  assert.equal(h.updater.listenerCount('update-downloaded'), 1);
  finish({ updateInfo: { version: '1.5.2' } });
  assert.equal((await first).success, true);
  await second;
  assert.equal(h.context.launcherAppUpdateTimer.delay, 30 * 60 * 1000);
  h.updater.checkForUpdates = () => { throw new Error('offline'); };
  assert.equal((await h.context.checkLauncherAppUpdates()).success, false);
  assert.equal(h.context.launcherAppUpdateTimer.delay, 60 * 1000);
  assert.equal(h.context.launcherAppUpdateState.status, 'error');
});

test('downloaded updates install without a renderer and wait for a running profile migration', async () => {
  const h = updaterHarness();
  h.context.setupLauncherAppAutoUpdater();
  h.setMigrationActive(true);
  h.updater.emit('update-downloaded', { version: '1.5.2' });
  assert.equal(h.context.launcherAppUpdateState.status, 'downloaded');
  h.timers.find(timer => timer.delay === 650).callback();
  assert.equal(h.installations.length, 0);
  assert.equal((await h.context.installDownloadedLauncherAppUpdate()).success, false);
  h.setMigrationActive(false);
  h.timers.find(timer => timer.delay === 5000).callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.installations, [['quit']]);
  await h.context.installDownloadedLauncherAppUpdate();
  assert.equal(h.installations.length, 1);
  assert.equal(h.context.launcherAppUpdateState.status, 'installing');
  assert.equal(h.updater.autoInstallOnAppQuit, false);
});

test('an interrupted download clears installation readiness and schedules retry', async () => {
  const h = updaterHarness();
  h.context.setupLauncherAppAutoUpdater();
  h.updater.emit('error', new Error('Connection reset during download'));
  assert.equal(h.context.launcherAppUpdateReady, false);
  assert.equal((await h.context.installDownloadedLauncherAppUpdate()).success, false);
  assert.equal(h.installations.length, 0);
  assert.equal(h.context.launcherAppUpdateTimer.delay, 60000);
});

test('failed supervisor startup and missing rollback never quit the application', async () => {
  for (const missingRollback of [false, true]) {
    const h = updaterHarness();
    h.context.setupLauncherAppAutoUpdater();
    h.updater.emit('update-downloaded', { version: '1.5.5' });
    if (missingRollback) h.context.UPDATE_RECOVERY.prepare = async () => ({ rollbackAvailable: false });
    else h.context.UPDATE_RECOVERY.startSupervisor = async () => { throw new Error('Supervisor unavailable'); };
    assert.equal((await h.context.installDownloadedLauncherAppUpdate()).success, false);
    assert.equal(h.installations.length, 0);
    assert.equal(h.context.launcherAppUpdateReady, false);
  }
});

test('a renderer reconnect restores update state without replacing a more recent event', async () => {
  const previousWindow = global.window;
  let event, resolveState;
  global.window = { electronAPI: {
    onLauncherAppUpdateState: callback => { event = callback; },
    getLauncherAppUpdateState: () => new Promise(resolve => { resolveState = resolve; })
  } };
  try {
    const states = [], launcher = Object.assign(Object.create(Launcher.prototype), {
      handleLauncherAppUpdateState: state => states.push(state.status)
    });
    launcher.setupLauncherAppUpdateSync();
    resolveState({ status: 'downloaded' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(states, ['downloaded']);
    states.length = 0;
    launcher.setupLauncherAppUpdateSync();
    event({ status: 'installing' });
    resolveState({ status: 'downloaded' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(states, ['installing']);
  } finally { global.window = previousWindow; }
});

test('an untrusted cached update never starts an installer or closes the app', async () => {
  const h = updaterHarness();
  h.context.setupLauncherAppAutoUpdater();
  h.context.WINDOWS_SECURITY.verifyUpdateFile = async () => { throw new Error('Invalid signature'); };
  h.updater.emit('update-downloaded', { version: '1.5.4' });
  assert.equal((await h.context.installDownloadedLauncherAppUpdate()).success, false);
  assert.equal(h.installations.length, 0);
  assert.equal(h.context.launcherAppUpdateReady, false);
  assert.equal(h.context.launcherAppUpdateState.status, 'error');
});
