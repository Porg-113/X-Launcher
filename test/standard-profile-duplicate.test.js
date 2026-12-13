'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const readSplitSource = require('./read-split-source');
const { synchronizeProfileSettings } = require('../src/core/profile-settings-sync');
const main = readSplitSource(path.join(__dirname, '../src/main.js'));
const renderer = readSplitSource(path.join(__dirname, '../app.js'));
const Launcher = new Function(renderer.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('the standard profile exposes duplication through its three-dot menu', () => {
  const previousDocument = global.document;
  const list = {};
  global.document = { getElementById: id => id === 'packs-list' ? list : null };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      availableVersions: [], packsConfig: { packs: [] }, getStandardAvailableVersions: () => [],
      updatePackModChoiceAvailability() {}, prepareMotionGroup() {}, renderStartPackSelect() {}
    });
    launcher.renderPacks();
    assert.match(list.innerHTML, /aria-label="Profil-Aktionen für Launcher-Standard"/);
    assert.match(list.innerHTML, /data-pack-action="duplicate" data-pack-id=""/);
    assert.doesNotMatch(list.innerHTML, /data-pack-action="delete"/);
    let duplicated;
    launcher.closeInstalledModMenus = () => {};
    launcher.duplicatePack = id => { duplicated = id; };
    launcher.handlePacksListClick({ target: { closest: () => ({
      getAttribute: name => name === 'data-pack-action' ? 'duplicate' : ''
    }) } });
    assert.equal(duplicated, '');
  } finally { global.document = previousDocument; }
});

test('standard duplication copies custom mod locations and managed state into an independent profile', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'standard-profile-copy-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const gameDir = path.join(directory, 'minecraft'), modsDir = path.join(directory, 'custom-mods');
  const configDir = path.join(directory, 'launcher'), packsDir = path.join(configDir, 'packs');
  const write = (base, name, contents) => {
    const file = path.join(base, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, contents); return file;
  };
  const sourceContext = {
    loader: 'fabric', versionId: 'fabric-loader-0.20.1-26.3', gameDir, modsDir,
    resourcepacksDir: path.join(gameDir, 'resourcepacks'), shaderpacksDir: path.join(gameDir, 'shaderpacks'),
    stateFile: path.join(configDir, 'mods-state.json'), libraryDir: path.join(configDir, 'mods-library'),
    disabledModsDir: path.join(configDir, '.x-disabled-mods')
  };
  const mod = write(modsDir, 'test.jar', 'mod');
  const library = write(sourceContext.libraryDir, 'project/test.jar', 'library');
  const disabled = write(sourceContext.disabledModsDir, 'disabled.jar', 'disabled');
  write(gameDir, 'resourcepacks/example.zip', 'resource');
  write(gameDir, 'shaderpacks/example.zip', 'shader');
  write(gameDir, 'options.txt', 'fov:90\n');
  write(gameDir, 'config/example.json', '{"enabled":true}');
  write(gameDir, 'saves/My world/level.dat', 'world');
  write(gameDir, 'versions/runtime.json', 'do not copy');
  write(gameDir, 'assets/index.json', 'do not copy');
  write(gameDir, 'launcher_accounts.json', 'do not copy');
  const originalState = JSON.stringify({ projects: {
    [`file:${mod}`]: { projectId: `file:${mod}`, filePath: mod, versions: { test: { libraryPath: library } } },
    disabled: { filePath: disabled }
  } });
  write(configDir, 'mods-state.json', originalState);
  let id = 0, locked = false;
  const state = { activePackId: '', packs: [] };
  const duplicate = vm.runInNewContext(`(${main.slice(main.indexOf('async function duplicatePack('), main.indexOf('\nfunction renamePack('))})`, {
    fs, path, PACKS_DIR: packsDir, DEFAULT_MINECRAFT_DIR: gameDir, DISABLED_MODS_DIR_NAME: '.x-disabled-mods',
    BACKGROUND_TASKS: { report() {} }, copyWithProgress: require('../src/core/copy-with-progress'),
    isMinecraftMutationLocked: () => locked, MODS_ENGINE: { isVersionChangeActive: () => false },
    getStandardModContext: () => sourceContext, readPacksState: () => state, writePacksState() {},
    createPackId: () => `copy-${++id}`, sanitizePathSegment: value => value,
    ensureDir: dir => fs.mkdirSync(dir, { recursive: true }), getComparablePath: value => path.resolve(value).toLowerCase(),
    getConfiguredStandardModsDir: () => modsDir, synchronizeProfileSettings,
    ensureProfileIngameSettingsFile() {}, syncOfficialLauncherProfiles() {}, updateActiveModFolderWatchers() {},
    getPacksConfig: () => state, logger: { warn() {} }, serializeError: error => ({ message: error.message })
  });
  assert.equal((await duplicate('')).success, true);
  const copy = state.packs[0];
  assert.equal(copy.name, 'Launcher-Standard Kopie');
  assert.equal(copy.versionId, sourceContext.versionId);
  assert.equal(copy.installStandardMods, true);
  assert.equal(state.activePackId, copy.id);
  for (const [name, expected] of [['mods/test.jar', 'mod'], ['mods-library/project/test.jar', 'library'],
    ['.x-disabled-mods/disabled.jar', 'disabled'], ['resourcepacks/example.zip', 'resource'],
    ['shaderpacks/example.zip', 'shader'], ['saves/My world/level.dat', 'world']]) {
    assert.equal(fs.readFileSync(path.join(copy.packDir, name), 'utf8'), expected);
  }
  for (const name of ['versions', 'assets', 'launcher_accounts.json']) assert.equal(fs.existsSync(path.join(copy.packDir, name)), false);
  const copiedState = JSON.parse(fs.readFileSync(path.join(copy.packDir, 'mods-state.json'), 'utf8'));
  const copiedMod = path.join(copy.modsDir, 'test.jar');
  assert.equal(copiedState.projects[`file:${copiedMod}`].filePath, copiedMod);
  assert.equal(copiedState.projects[`file:${copiedMod}`].versions.test.libraryPath, path.join(copy.packDir, 'mods-library/project/test.jar'));
  assert.equal(copiedState.projects.disabled.filePath, path.join(copy.packDir, '.x-disabled-mods/disabled.jar'));
  fs.writeFileSync(copiedMod, 'changed');
  assert.equal(fs.readFileSync(mod, 'utf8'), 'mod');
  assert.equal(fs.readFileSync(sourceContext.stateFile, 'utf8'), originalState);
  assert.equal((await duplicate('')).success, true);
  assert.equal(state.packs[1].name, 'Launcher-Standard Kopie 2');
  locked = true;
  assert.equal((await duplicate('')).success, false);
  assert.equal(state.packs.length, 2);
});
