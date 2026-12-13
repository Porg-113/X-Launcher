'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const readSplitSource = require('./read-split-source');
const main = readSplitSource(path.join(__dirname, '../src/main.js'));
const renderer = readSplitSource(path.join(__dirname, '../app.js'));
const Launcher = new Function(renderer.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('renaming persists the label while retaining profile identity, folders, version and selection', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-rename-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'packs.json');
  const original = { id: 'mine', name: 'Old', versionId: 'fabric-loader-0.20.1-26.3',
    packDir: '/profiles/mine', modsDir: '/profiles/mine/mods', installStandardMods: true, createdAt: '2026-01-01' };
  fs.writeFileSync(file, JSON.stringify({ activePackId: 'other', packs: [original, { id: 'other', name: 'Other' }] }));
  const readState = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  let writes = 0, syncs = 0;
  const normalizeStart = main.indexOf('function normalizePackName(');
  const normalizePackName = vm.runInNewContext(`(${main.slice(normalizeStart, main.indexOf('\nfunction createPackId(', normalizeStart))})`);
  const rename = vm.runInNewContext(`(${main.slice(main.indexOf('function renamePack('), main.indexOf('\nfunction setActivePack('))})`, {
    normalizePackName, readPacksState: readState,
    writePacksState(state) { writes++; fs.writeFileSync(file, JSON.stringify(state)); },
    syncOfficialLauncherProfiles() { syncs++; }, getPacksConfig: () => ({ success: true, ...readState() })
  });
  const result = rename('mine', '  Meine   Überlebenswelt 🐾  ');
  assert.equal(result.success, true);
  assert.equal(result.activePackId, 'other');
  const saved = readState().packs[0];
  assert.equal(saved.name, 'Meine Überlebenswelt 🐾');
  for (const key of Object.keys(original).filter(key => key !== 'name')) assert.deepEqual(saved[key], original[key]);
  assert.ok(saved.updatedAt);
  assert.equal(syncs, 1);
  rename('mine', saved.name);
  assert.equal(writes, 1, 'an unchanged name does not rewrite state');
  assert.equal(rename('mine', ' \n ').success, false);
  assert.equal(rename('missing', 'New').success, false);
  assert.equal(rename('', 'Standard renamed').success, false);
  assert.equal(writes, 1);
});

test('rename dialog opens with the current name and updates all name displays after saving', async () => {
  const previousWindow = global.window, previousDocument = global.document;
  let opened = 0, closed = 0, focused = 0, selected = 0, rendered = 0, updated = 0, refreshedSearch = 0;
  const dialog = { showModal() { opened++; }, close() { closed++; } };
  const input = { value: '', focus() { focused++; }, select() { selected++; } };
  const save = {};
  global.document = { getElementById: id => ({ 'profile-rename-dialog': dialog, 'profile-rename-input': input, 'profile-rename-save-btn': save })[id] };
  let finish, requests = 0;
  global.window = { electronAPI: { renamePack: () => { requests++; return new Promise(resolve => { finish = resolve; }); } } };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      packsConfig: { activePackId: 'mine', packs: [{ id: 'mine', name: 'Old' }] }, launcherStatus: {},
      renderPacks() { rendered++; }, updatePackContextUI() { updated++; },
      renderModrinthResults(options) { if (options.force) refreshedSearch++; }, showNotification() {}
    });
    launcher.renamePack('mine');
    assert.equal(opened, 1);
    assert.equal(input.value, 'Old');
    assert.equal(focused, 1);
    assert.equal(selected, 1);
    input.value = 'New';
    const pending = launcher.saveProfileRename();
    await launcher.saveProfileRename();
    assert.equal(requests, 1);
    assert.equal(save.disabled, true);
    finish({ success: true, activePackId: 'mine', packs: [{ id: 'mine', name: 'New' }] });
    await pending;
    assert.equal(launcher.getActivePack().name, 'New');
    assert.equal(launcher.launcherStatus.activePackName, 'New');
    assert.equal(rendered, 1);
    assert.equal(updated, 1);
    assert.equal(refreshedSearch, 1);
    assert.equal(closed, 1);
    assert.equal(save.disabled, false);
    input.value = 'Retry';
    const failure = launcher.saveProfileRename();
    finish({ success: false, error: 'Could not write state' });
    await failure;
    assert.equal(closed, 1, 'failed saving leaves the dialog open for correction or retry');
    assert.equal(launcher.getActivePack().name, 'New');
  } finally { global.window = previousWindow; global.document = previousDocument; }
});
