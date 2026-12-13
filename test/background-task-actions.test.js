'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const readSplitSource = require('./read-split-source');
const { createBackgroundTasks } = require('../src/core/background-tasks');
const main = readSplitSource(path.join(__dirname, '../src/main.js'));
const renderer = readSplitSource(path.join(__dirname, '../app.js'));
const Launcher = new Function(renderer.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('all install, import, download and delete IPCs receive separate background progress', async () => {
  const store = createBackgroundTasks(), handlers = new Map();
  const register = vm.runInNewContext(`(${main.slice(main.indexOf('function registerIpcHandler('), main.indexOf('\nconst hasSingleInstanceLock'))})`, {
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, BACKGROUND_TASKS: store,
    readPacksState() { throw new Error('Unrelated IPCs must not read profile state'); },
    logger: { error() {} }, process, serializeError: error => ({ message: error.message }), getUserFacingErrorMessage: error => error.message
  });
  const channels = [...main.matchAll(/registerIpcHandler\('((?:install|import|download|remove|delete|clear)-[^']+)'/g)]
    .map(match => match[1]).filter(channel => channel !== 'install-app-update');
  for (const channel of channels) {
    register(channel, async () => ({ success: true }));
    assert.equal((await handlers.get(channel)({}, 'test-item')).success, true);
  }
  assert.equal(store.list().length, channels.length);
  assert.ok(store.list().every(task => task.state === 'finished' && task.progress === 100));
  register('get-test-state', async () => ({ success: true }));
  await handlers.get('get-test-state')({}, 'test-item');
  assert.equal(store.list().length, channels.length);
});

test('content installation and removal methods do not open or dismiss blocking loaders', () => {
  for (const name of ['deletePack', 'downloadOnlineSkin', 'chooseSkin', 'removeSkin', 'clearSkin',
    'removeIncompatibleMods', 'removeMod', 'cleanupNumberedAndDuplicateMods', 'installFabric',
    'importDroppedMods', 'importDroppedResourcePacks', 'installHostedServerModrinthMod', 'createHostedServer']) {
    const method = Launcher.prototype[name].toString();
    assert.doesNotMatch(method, /this\.(?:showLoading|hideLoading)\(/, name);
  }
});

test('launcher update screen shows download progress without an installation confirmation', () => {
  const previousDocument = global.document;
  const attributes = {};
  let visible = false;
  const elements = { 'update-overlay': { classList: { remove() { visible = true; } }, setAttribute: (key, value) => { attributes[key] = value; } },
    'update-title': {}, 'update-message': {}, 'update-percent': {}, 'update-progress': { style: {} } };
  global.document = { getElementById: id => elements[id] };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), { localizeText: value => value });
    launcher.showLauncherUpdateOverlay({ title: 'Update', message: 'Downloading', progress: 47 });
    assert.equal(visible, true);
    assert.equal(elements['update-percent'].textContent, '47%');
    assert.equal(elements['update-progress'].style.width, '47%');
    assert.equal(attributes['aria-hidden'], 'false');
    assert.doesNotMatch(Launcher.prototype.handleLauncherAppUpdateState.toString(), /showConfirm|confirm\(/);
    assert.doesNotMatch(Launcher.prototype.installLauncherAppUpdateManually.toString(), /showConfirm|confirm\(/);
  } finally { global.document = previousDocument; }
});
