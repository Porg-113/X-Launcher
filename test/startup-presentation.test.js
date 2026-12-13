'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const readSplitSource = require('./read-split-source');
const root = path.join(__dirname, '..');
const renderer = readSplitSource(path.join(root, 'app.js'));
const Launcher = new Function(renderer.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('installed names retain Unicode letters and remove file extensions, digits and punctuation', () => {
  const launcher = Object.create(Launcher.prototype);
  for (const [raw, expected] of [
    ['Sodium-0.6.13+mc1.21.4.jar', 'Sodium mc'],
    ['[Fabric] Better-F3 (v12.0)!', 'Fabric Better F v'],
    ['\u00c4pfel_\u00dcbergr\u00f6\u00dfe 42.zip', '\u00c4pfel \u00dcbergr\u00f6\u00dfe'],
    ['\u65e5\u672c\u8a9e-\u4fbf\u5229 123', '\u65e5\u672c\u8a9e \u4fbf\u5229'],
    ['123-!@.jar', 'Unbenannt'],
    ['Already Readable', 'Already Readable']
  ]) assert.equal(launcher.formatInstalledContentName(raw), expected);
});

test('native startup window has a dark background and waits for both paint and content', () => {
  let migrationActive = false;
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const start = main.indexOf('function createWindow()'), end = main.indexOf('\nfunction resolveLauncherIconPath()', start);
  class Window extends EventEmitter {
    constructor(options) { super(); this.options = options; this.webContents = new EventEmitter(); this.shows = 0; }
    isDestroyed() { return false; }
    loadFile() { return Promise.resolve(); }
    show() { this.shows++; }
  }
  const create = vm.runInNewContext(`(${main.slice(start, end)})`, {
    BrowserWindow: Window, resolveLauncherIconPath: () => '', getThemeConfig: () => ({}),
    hasCurrentRendererBundle: () => true, windowCreateCount: 0, launcherWindows: new Set(), mainWindow: null,
    path, __dirname: path.join(root, 'src'), logger: { error() {} },
    scheduleWindowGroupStateSync() {}, Menu: { setApplicationMenu() {} },
    MODS_ENGINE: { isVersionChangeActive: () => migrationActive }
  });
  for (const paintFirst of [false, true]) {
    const window = create();
    assert.equal(window.options.show, false);
    assert.equal(window.options.backgroundColor, '#000000');
    if (paintFirst) window.emit('ready-to-show');
    else { window.__xLauncherContentReady = true; window.__xLauncherShowWhenReady(); }
    assert.equal(window.shows, 0);
    if (paintFirst) { window.__xLauncherContentReady = true; window.__xLauncherShowWhenReady(); }
    else window.emit('ready-to-show');
    assert.equal(window.shows, 1);
    let prevented = false;
    migrationActive = true;
    window.emit('close', { preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    migrationActive = false;
    prevented = false;
    window.emit('close', { preventDefault() { prevented = true; } });
    assert.equal(prevented, false);
  }
});

test('local profiles render before online versions or Java details and startup requests are shared', async () => {
  const previousWindow = global.window;
  let requests = 0, rendered = 0, background = 0, present;
  const packs = { success: true, activePackId: 'preferred', standardVersionId: 'default',
    packs: [{ id: 'preferred', name: 'Preferred', versionId: 'profile-version' }] };
  global.window = { electronAPI: { getPacks: async () => { requests++; return packs; } },
    setTimeout() { background++; } };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      startupPresentationPromise: new Promise(resolve => { present = resolve; }),
      renderStartPackSelect() { rendered++; }, renderPacks() {}, updatePackContextUI() {}
    });
    await Promise.all([launcher.loadStartupProfiles(), launcher.refreshPackContext({ startup: true })]);
    assert.equal(requests, 1);
    assert.equal(rendered, 1);
    assert.equal(launcher.selectedVersionId, 'profile-version');
    assert.equal(launcher.packsConfig, packs);
    assert.equal(background, 0, 'expensive profile details must wait for the first window presentation');
    present();
    await Promise.resolve();
    assert.equal(background, 1);
  } finally { global.window = previousWindow; }
});

test('renderer signals its first ready screen after painting and signals only once', async () => {
  const previousWindow = global.window;
  const frames = [];
  let notifications = 0;
  global.window = { requestAnimationFrame: callback => frames.push(callback),
    electronAPI: { notifyRendererReady: async () => { notifications++; } } };
  try {
    const launcher = Object.create(Launcher.prototype);
    const ready = launcher.notifyStartupReady();
    assert.equal(ready, launcher.notifyStartupReady());
    assert.equal(notifications, 0);
    frames.shift()();
    assert.equal(notifications, 0);
    frames.shift()();
    await ready;
    assert.equal(notifications, 1);
  } finally { global.window = previousWindow; }
});

test('slow configuration does not block the first authenticated screen', async () => {
  const previousWindow = global.window;
  global.window = { electronAPI: {} };
  let finishConfiguration;
  const configuration = new Promise(resolve => { finishConfiguration = resolve; });
  let presented = false;
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    setupEventListeners() {}, setupNavigation() {}, setupScrollFade() {}, setupWindowStateSync() {},
    loadStartupProfiles: () => configuration, loadThemeConfig: () => configuration,
    loadAuthConfig: () => configuration, setupWindowGroupSync() {}, setupLauncherAppUpdateSync() {},
    setupReactBitsMotion() {}, async loadUserInfo() {},
    async notifyStartupReady() { presented = true; }, setupMinecraftLifecycleSync() {},
    completeStartupUiInitialization() {}, applyTheme() {}
  });
  try {
    const initialization = launcher.init();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(presented, true);
    finishConfiguration();
    await initialization;
  } finally { global.window = previousWindow; }
});

test('reading unchanged saved accounts does not rewrite account storage', () => {
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const start = main.indexOf('function getAccountsConfig()');
  const end = main.indexOf('\nfunction upsertSavedAccount', start);
  const user = { username: 'Player', uuid: 'abc' };
  const state = { activeAccountId: 'abc', accounts: [{ id: 'abc', user }] };
  let writes = 0;
  const getAccounts = vm.runInNewContext(`(${main.slice(start, end)})`, {
    readSavedUserFile: () => ({ ...user }), readAccountsState: () => state,
    normalizeAccountEntry: ({ user }) => ({ id: 'abc', user }),
    upsertSavedAccount() { writes++; return state; }, accountsConfigFromState: value => value
  });
  assert.equal(getAccounts(), state);
  assert.equal(getAccounts(), state);
  assert.equal(writes, 0);
});

test('manual color input overrides skin and animated colors and persists the chosen color', () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const previousStorage = global.localStorage;
  const controls = Object.fromEntries([['red-slider', '140'], ['green-slider', '60'], ['blue-slider', '220']].map(([id, value]) => [id, { value, disabled: true }]));
  const stored = new Map();
  global.window = {};
  global.document = { getElementById: id => controls[id], querySelector: () => null };
  global.localStorage = { setItem: (key, value) => stored.set(key, value) };
  let saves = 0;
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    rgbModeEnabled: true, skinColorSyncEnabled: true, skinColorSyncStorageKey: 'skinSync',
    skinPrimaryColor: '#ffffff', skinConfig: { activeSkin: {} },
    scheduleThemeModeSave() {}, setRgbModeEnabled(value) { this.rgbModeEnabled = value; },
    applyTheme() {}, updateRGBDisplay() {}, schedulePrimaryColorSave() { saves++; }
  });
  try {
    launcher.updateSkinColorSettingUI();
    assert.ok(Object.values(controls).every(control => control.disabled === false));
    launcher.handleRGBChange();
    assert.equal(launcher.rgbModeEnabled, false);
    assert.equal(launcher.skinColorSyncEnabled, false);
    assert.equal(launcher.skinPrimaryColor, null);
    assert.equal(launcher.primaryColor, '#8c3cdc');
    assert.equal(stored.get('skinSync'), 'false');
    assert.equal(stored.get('primaryColor'), '#8c3cdc');
    assert.equal(saves, 1);
  } finally {
    global.window = previousWindow;
    global.document = previousDocument;
    global.localStorage = previousStorage;
  }
});

test('main module does not repair mods or synchronize profiles before creating a window', () => {
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const initialization = main.slice(main.indexOf('ensureDir(CONFIG_DIR);'), main.indexOf('function getLiveLauncherWindows()'));
  assert.doesNotMatch(initialization, /repairInstalledBundledMods\(\);/);
  assert.doesNotMatch(initialization, /syncOfficialLauncherProfiles\(\);/);
});

test('startup binds RGB input events and keeps saved values, slider positions and labels synchronized', () => {
  assert.match(renderer, /setupEventListeners\(\)\s*\{[\s\S]*?this\.initializeRGBSliders\(\)/);
  const previousDocument = global.document;
  const controls = {};
  for (const color of ['red', 'green', 'blue']) {
    controls[`${color}-slider`] = { value: 0, addEventListener(type, callback) { this[type] = callback; } };
    controls[`${color}-value`] = { textContent: '' };
  }
  global.document = { getElementById: id => controls[id] };
  let changes = 0;
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    rgb: { r: 12, g: 34, b: 56 }, updateSkinColorSettingUI() {}, handleRGBChange() { changes++; }
  });
  try {
    launcher.initializeRGBSliders();
    controls['red-slider'].input();
    assert.equal(changes, 1);
    launcher.rgb = { r: 80, g: 100, b: 120 };
    launcher.updateRGBDisplay();
    for (const [color, value] of [['red', 80], ['green', 100], ['blue', 120]]) {
      assert.equal(Number(controls[`${color}-slider`].value), value);
      assert.equal(Number(controls[`${color}-value`].textContent), value);
    }
  } finally { global.document = previousDocument; }
});


test('official launcher cleanup removes only legacy X profiles and never exports new profiles', () => {
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const start = main.indexOf('function syncOfficialLauncherProfiles()');
  const end = main.indexOf('\nfunction getActivePack()', start);
  let saved = { profiles: { vanilla: { name: 'My world' }, 'x-launcher-standard': {}, 'x-launcher-pack-old': {} }, settings: { keep: true }, selectedProfile: 'vanilla' }, writes = 0;
  const sync = vm.runInNewContext(`(${main.slice(start, end)})`, {
    fs: { existsSync: () => true }, getOfficialLauncherProfilesPath: () => '/game/launcher_profiles.json',
    readOfficialLauncherProfiles: () => JSON.parse(JSON.stringify(saved)),
    getSelectedVersionId: () => 'version', getStandardModContext: () => ({ gameDir: '/game', modsDir: '/game/mods', versionId: 'version' }),
    readPacksState: () => ({ packs: [] }), getOfficialLauncherProfileIdForContext: () => 'standard',
    createOfficialLauncherProfileEntry: context => ({ created: new Date().toISOString(), lastUsed: new Date().toISOString(), lastVersionId: context.versionId }),
    ensureDir() {}, DEFAULT_MINECRAFT_DIR: '/game', path,
    writeOfficialLauncherProfiles(data) { saved = data; writes++; },
    logger: { warn() {} }, serializeError: String
  });
  assert.equal(sync(), true);
  assert.equal(writes, 1);
  assert.deepEqual(saved, { profiles: { vanilla: { name: 'My world' } }, settings: { keep: true }, selectedProfile: 'vanilla' });
  assert.equal(sync(), true);
  assert.equal(writes, 1);
});

test('profile operations do not create an official launcher profiles file', () => {
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const start = main.indexOf('function syncOfficialLauncherProfiles()');
  const end = main.indexOf('\nfunction getActivePack()', start);
  const sync = vm.runInNewContext(`(${main.slice(start, end)})`, {
    fs: { existsSync: () => false }, getOfficialLauncherProfilesPath: () => '/missing/launcher_profiles.json'
  });
  assert.equal(sync(), true);
});

test('installation progress stays inline without opening or closing a global loader', () => {
  const previousDocument = global.document;
  const status = { hidden: true, textContent: '' };
  global.document = { getElementById: id => id === 'content-install-status' ? status : null };
  const locks = [];
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    showLoading() { throw new Error('installation opened overlay'); },
    hideLoading() { throw new Error('installation closed unrelated overlay'); },
    setModOperationControlsDisabled(value) { locks.push(value); }
  });
  try {
    launcher.handleModOperationProgress({ Operation: 'ModInstallation', Status: 'Running', Stage: 'CheckingMods', progress: 35 });
    assert.equal(status.hidden, false);
    assert.match(status.textContent, /35%/);
    assert.equal(launcher.modOperationActive, true);
    launcher.handleModOperationProgress({ Operation: 'ModInstallation', Status: 'Finished' });
    assert.equal(status.hidden, true);
    assert.equal(launcher.modOperationActive, false);
    assert.deepEqual(locks, [true, false]);
    for (const name of ['installModrinthMod', 'installCurseForgeProject', 'createWorldWithDatapack', 'confirmModrinthDatapackInstall']) {
      assert.doesNotMatch(Launcher.prototype[name].toString(), /this\.(?:showLoading|hideLoading)\(/, name);
    }
  } finally { global.document = previousDocument; }
});

test('repeated install progress restores controls to their original state', () => {
  const previousDocument = global.document;
  const controls = [{ disabled: false, dataset: {} }, { disabled: true, dataset: {} }];
  global.document = { getElementById: id => id === 'version-select' ? controls[0] : id === 'launch-btn' ? controls[1] : null };
  try {
    const launcher = Object.create(Launcher.prototype);
    launcher.setModOperationControlsDisabled(true);
    launcher.setModOperationControlsDisabled(true);
    launcher.setModOperationControlsDisabled(false);
    assert.equal(controls[0].disabled, false);
    assert.equal(controls[1].disabled, true);
  } finally { global.document = previousDocument; }
});

test('bursts of installation status updates render once per frame and retain the latest state', () => {
  const previousWindow = global.window;
  const frames = [];
  global.window = { requestAnimationFrame: callback => frames.push(callback) };
  let renders = 0;
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    contentOperationStates: new Map(), installedModProjectIds: new Set(),
    getActiveContentOperationContextKey: () => 'global', renderModrinthResults() { renders++; }
  });
  try {
    for (let revision = 1; revision <= 100; revision++) {
      launcher.applyContentOperationStatus({ key: 'test', projectId: 'test', contextKey: 'global', state: 'installing', revision });
    }
    assert.equal(frames.length, 1);
    assert.equal(renders, 0);
    frames.shift()();
    assert.equal(renders, 1);
    assert.equal(launcher.contentOperationStates.get('test').revision, 100);
  } finally { global.window = previousWindow; }
});

test('live search debounces typing, accepts one character and invalidates old requests immediately', () => {
  const previousWindow = global.window, previousDocument = global.document;
  const timers = new Map();
  let nextTimer = 0;
  const input = { value: 's' }, searches = [];
  global.window = { requestAnimationFrame: () => 1, setTimeout(callback, delay) { assert.equal(delay, 180); timers.set(++nextTimer, callback); return nextTimer; }, clearTimeout(id) { timers.delete(id); } };
  global.document = { getElementById: () => input };
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    modrinthSearchRequestId: 1,
    searchModrinthMods(options) { searches.push({ query: input.value, options }); }
  });
  const fire = () => { const [id, callback] = timers.entries().next().value; timers.delete(id); callback(); };
  try {
    launcher.handleModrinthSearchInput();
    assert.equal(launcher.modrinthSearchRequestId, 2);
    assert.equal(searches.length, 0);
    fire();
    assert.equal(searches[0].query, 's');
    assert.equal(searches[0].options.showLoading, false);
    input.value = 'so'; launcher.handleModrinthSearchInput();
    input.value = 'sod'; launcher.handleModrinthSearchInput();
    assert.equal(timers.size, 1);
    fire();
    assert.equal(searches[1].query, 'sod');
    input.value = ''; launcher.handleModrinthSearchInput(); fire();
    assert.equal(searches[2].query, '');
    input.value = 'a'; launcher.handleModrinthSearchInput();
    launcher.submitModrinthSearch();
    assert.equal(timers.size, 0, 'Enter must cancel the pending automatic request');
    assert.equal(searches[3].query, 'a');
    launcher.handleModrinthSearchInput({ composing: true });
    assert.equal(timers.size, 0, 'composition must finish before searching');
  } finally { global.window = previousWindow; global.document = previousDocument; }
});

test('live local filtering paints once per frame while cached searches avoid duplicate network requests', async () => {
  const previousWindow = global.window, previousDocument = global.document;
  const frames = [];
  const input = { value: 's' };
  global.window = { requestAnimationFrame(callback) { frames.push(callback); return frames.length; }, clearTimeout() {}, setTimeout() { return 1; },
    electronAPI: { searchModrinthMods() { throw new Error('cached search made network request'); } } };
  global.document = { getElementById: () => input };
  let filters = 0, applied = 0;
  const cached = { success: true, results: [] };
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    modrinthSearchRequestId: 0, applyModrinthLocalSearch() { filters++; },
    getModrinthTypeConfig: () => ({ value: 'mod' }), getActiveModrinthTarget: () => ({}),
    getCachedModrinthSearch: () => cached, applyModrinthSearchResult(result) { assert.equal(result, cached); applied++; }
  });
  try {
    launcher.handleModrinthSearchInput();
    input.value = 'so'; launcher.handleModrinthSearchInput();
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.equal(filters, 1);
    assert.equal(await launcher.searchModrinthMods({ showLoading: false }), true);
    assert.equal(applied, 1);
    assert.equal(launcher.modrinthSearchInFlight, false);
  } finally { global.window = previousWindow; global.document = previousDocument; }
});

test('Modrinth discovery never starts a managed mod synchronization or writes cache synchronously', () => {
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const start = main.indexOf('async function searchModrinthMods(');
  const end = main.indexOf('\nfunction ', start);
  const search = main.slice(start, end);
  assert.match(search, /getInstalledManagedModProjectIds\(modContext.versionId, \{ modContext, sync: false \}\)/);
  assert.doesNotMatch(search, /getInstalledManagedModProjectIds\(modContext.versionId, \{ modContext \}\)/);
  const cacheStart = main.indexOf('function persistModrinthCatalogResult(');
  const cacheEnd = main.indexOf('\nasync function refreshCachedModrinthInstalledState', cacheStart);
  assert.doesNotMatch(main.slice(cacheStart, cacheEnd), /writeJsonFileAtomic|writeFileSync/);
});

test('profile version change uses one migration, refreshes only local context and reads mods without another sync', async () => {
  const previousWindow = global.window;
  const previousDocument = global.document;
  const closeButton = { disabled: false };
  global.document = { getElementById: () => closeButton };
  const calls = [];
  global.window = { electronAPI: { async setSelectedVersion(version) { calls.push(['migrate', version]); return { success: true, selectedVersionId: version }; } } };
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    getActiveContextVersionId: () => 'old', getActivePack: () => ({ name: 'Profile' }),
    showLoading(text, options) { assert.equal(options.lock, true); assert.equal(closeButton.disabled, true); },
    hideLoading(force) { assert.equal(force, true); }, showNotification() {},
    renderModsProfileVersionSelect() {}, updateModsTabVisibility() {},
    async refreshPackContext(options) { calls.push(['context', options]); },
    async loadMods(options) { calls.push(['mods', options]); }
  });
  try {
    await launcher.changeActiveProfileVersion('new');
    assert.deepEqual(calls, [ ['migrate', 'new'],
      ['context', { localOnly: true, reloadMods: false, reloadSearch: false }],
      ['mods', { skipManagedSync: true, force: true }] ]);
    assert.equal(launcher.selectedVersionId, 'new');
    assert.equal(launcher.loadingProcessLock, false);
    assert.equal(launcher.modOperationActive, false);
    assert.equal(closeButton.disabled, false);
  } finally { global.window = previousWindow; global.document = previousDocument; }
});

test('application quit is prevented before shutdown work while a profile migration is active', () => {
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const start = main.indexOf("app.on('before-quit'");
  const end = main.indexOf("app.on('activate'", start);
  let handler, locked = true, prevented = 0, cleanup = 0;
  vm.runInNewContext(main.slice(start, end), {
    app: { on(name, callback) { assert.equal(name, 'before-quit'); handler = callback; } },
    MODS_ENGINE: { isVersionChangeActive: () => locked, markActiveOperationsInterrupted() { cleanup++; } },
    closeMicrosoftLoginWindow() { cleanup++; }, stopAllHostedServerProcesses() { cleanup++; }
  });
  handler({ preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(cleanup, 0);
  locked = false;
  handler({ preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(cleanup, 3);
});
