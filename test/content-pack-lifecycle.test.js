'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const readSplitSource = require('./read-split-source');
const createModsEngine = require('../src/core/mods-engine');
const packState = require('../src/core/content-pack-state');
const { parseResourcePackMetadata, isResourcePackFormatCompatible } = require('../src/core/resource-pack-metadata');
const main = readSplitSource(path.join(__dirname, '..', 'src/main.js'));
const quiet = { info() {}, warn() {}, error() {} };

function fixture(t) {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-lifecycle-'));
  t.after(() => fs.rmSync(gameDir, { recursive: true, force: true }));
  const context = { gameDir, resourcepacksDir: path.join(gameDir, 'resourcepacks'), shaderpacksDir: path.join(gameDir, 'shaderpacks'),
    modsDir: path.join(gameDir, 'mods'), libraryDir: path.join(gameDir, 'library'), stateFile: path.join(gameDir, 'mods-state.json'),
    versionId: 'fabric-test', minecraftVersion: '26.3', type: 'global' };
  for (const name of ['modsDir', 'resourcepacksDir', 'shaderpacksDir']) fs.mkdirSync(context[name]);
  return context;
}

function unpacked(directory) {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'pack.mcmeta'), JSON.stringify({ pack: { min_format: 93, max_format: 97, description: 'test' } }));
  fs.writeFileSync(path.join(directory, 'pack.png'), Buffer.from('test-icon'));
}

function inventory(context, state = { downloads: { resourcepack: {}, shader: {} } }) {
  const runtime = { locked: false };
  const sandbox = { fs, path, Buffer, parseResourcePackMetadata, isResourcePackFormatCompatible, logger: quiet, serializeError: String,
    ensureDir: directory => fs.mkdirSync(directory, { recursive: true }),
    DEFAULT_MINECRAFT_DIR: context.gameDir,
    getComparablePath: value => path.resolve(value).toLowerCase(),
    isPathInsideDirectory: (parent, child) => { const relative = path.relative(parent, child); return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative); },
    isMinecraftMutationLocked: () => runtime.locked,
    readDownloadableModrinthState: () => state, writeDownloadableModrinthState() {},
    getDownloadableModrinthBucket: (state, type) => state.downloads[type],
    downloadableModrinthEntryMatchesContext: () => true,
    getDownloadableModrinthEntryProjectId: (key, entry) => entry.projectId || key.replace(/^global:/u, ''),
    getDownloadableModrinthContextKey: () => 'global',
    normalizeModrinthProjectType: value => value,
    createDownloadableModrinthStateKey: id => `global:${id}`,
    getActiveModContext: () => context,
    getModrinthDownloadTarget: type => ({ directory: type === 'shader' ? context.shaderpacksDir : context.resourcepacksDir }),
    uniqueStrings: entries => [...new Set(entries.filter(Boolean))],
    ...packState
  };
  vm.createContext(sandbox);
  const slices = [
    ['function getInstalledDownloadableModrinthProjectIds(', '\nasync function enrichDownloadableModrinthEntryMetadata('],
    ['function inspectResourcePack(', '\nasync function normalizeWrappedResourcePackArchive('],
    ['async function listDownloadablePackFilesRecursive(', '\nasync function updateDownloadableModrinthProjects('],
    ['function getDownloadableModrinthEntryPath(', '\nfunction findDownloadableModrinthFileBySha1('],
    ['function listReadableResourcePacks(', '\nasync function restoreSelectedResourcePacksFromProfiles('],
    ['function prepareSelectedResourcePacksForLaunch(', '\nfunction assertDirectoryHasNoSymbolicLinks(']
  ];
  for (const [start, end] of slices) vm.runInContext(main.slice(main.indexOf(start), main.indexOf(end, main.indexOf(start))), sandbox);
  return { sandbox, runtime };
}

test('inventory preserves similarly named packs and retains disabled packs with local icons', async t => {
  const context = fixture(t);
  for (const name of ['Crystal Tweaks', 'Crystal Tweaks-2', 'Other.disabled']) unpacked(path.join(context.resourcepacksDir, name));
  for (const name of ['Shader-v1.0.zip', 'Shader-v2.0.zip']) fs.writeFileSync(path.join(context.shaderpacksDir, name), 'different payloads');
  const { sandbox } = inventory(context);
  const before = fs.readdirSync(context.shaderpacksDir);
  const entries = await sandbox.getInstalledDownloadableModrinthEntries(context);
  assert.equal(entries.length, 5);
  assert.deepEqual(fs.readdirSync(context.shaderpacksDir), before);
  const disabled = entries.find(entry => entry.fileName === 'Other.disabled');
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.name, 'Other');
  assert.match(disabled.iconUrl, /^data:image\/png;base64,/u);
  assert.deepEqual(Array.from(sandbox.listReadableResourcePacks(context.resourcepacksDir).packNames).sort(), ['Crystal Tweaks', 'Crystal Tweaks-2']);
});

test('launch preflight loads only the saved selection, even with additional readable packs', t => {
  const context = fixture(t);
  unpacked(path.join(context.resourcepacksDir, 'Chosen'));
  unpacked(path.join(context.resourcepacksDir, 'Unused'));
  const optionsPath = path.join(context.gameDir, 'options.txt');
  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla","continuity:default","file/Chosen"]\nincompatibleResourcePacks:["file/Chosen","file/Unused"]\n');
  const { sandbox } = inventory(context);
  const first = sandbox.prepareSelectedResourcePacksForLaunch(context.gameDir, context.resourcepacksDir, { major: 97, minor: 1 });
  assert.deepEqual(Array.from(first.selected), ['vanilla', 'continuity:default', 'file/Chosen']);
  assert.match(fs.readFileSync(optionsPath, 'utf8'), /^incompatibleResourcePacks:\[\]$/mu);
  fs.writeFileSync(optionsPath, 'resourcePacks:[]\nincompatibleResourcePacks:[]\n');
  const second = sandbox.prepareSelectedResourcePacksForLaunch(context.gameDir, context.resourcepacksDir, { major: 97, minor: 1 });
  assert.deepEqual(Array.from(second.selected), ['vanilla']);
  assert.equal(packState.isContentPackSelected(context.gameDir, 'resourcepack', 'Chosen'), false);
  assert.equal(packState.isContentPackSelected(context.gameDir, 'resourcepack', 'Unused'), false);
});

test('Modrinth lookup recognizes normalized folders and never erases metadata during inventory', async t => {
  const context = fixture(t);
  const packPath = path.join(context.resourcepacksDir, 'Wrapped Pack');
  unpacked(packPath);
  const state = { downloads: { shader: {}, resourcepack: {
    'global:normalized': { projectId: 'normalized', title: 'Original title', path: packPath, fileName: 'Wrapped Pack', iconUrl: 'https://example.invalid/icon.png', structureNormalized: true },
    'global:transient': { projectId: 'transient', fileName: 'Updating.zip', path: path.join(context.resourcepacksDir, 'Updating.zip') }
  } } };
  const before = JSON.stringify(state);
  const { sandbox } = inventory(context, state);
  sandbox.verifyFileIntegrity = () => { throw Error('Directory must not be checked as a ZIP'); };
  sandbox.writeDownloadableModrinthState = () => { throw Error('Inventory must not write metadata'); };
  assert.deepEqual(Array.from(sandbox.getInstalledDownloadableModrinthProjectIds('resourcepack', context)), ['normalized']);
  const entries = await sandbox.getInstalledDownloadableModrinthEntries(context);
  assert.equal(entries[0].name, 'Original title');
  assert.match(entries[0].iconUrl, /^data:image\/png;base64,/u);
  assert.equal(JSON.stringify(state), before);
});

test('tracked normalized folders can be removed without deleting other packs or leaving stale selection', async t => {
  const context = fixture(t);
  const packPath = path.join(context.resourcepacksDir, 'Pack');
  unpacked(packPath);
  unpacked(path.join(context.resourcepacksDir, 'Pack-2'));
  fs.writeFileSync(path.join(context.gameDir, 'options.txt'), 'resourcePacks:["vanilla","file/Pack","file/Pack-2"]\n');
  const nrcPath = path.join(context.gameDir, 'optionsNRC.json');
  fs.writeFileSync(nrcPath, JSON.stringify({ _meta: { perVersion: { modern: { resourcePacks: ['file/Pack', 'file/Pack-2'] } } } }));
  const state = { downloads: { shader: {}, resourcepack: { 'global:test': { fileName: 'Pack', path: packPath } } } };
  const { sandbox, runtime } = inventory(context, state);
  runtime.locked = true;
  assert.equal((await sandbox.getInstalledDownloadableModrinthEntries(context)).find(entry => entry.path === packPath).canDelete, true);
  const released = [];
  sandbox.releaseResourcePackForRemoval = async filePath => released.push(filePath);
  const result = await sandbox.removeDownloadableModrinthEntry('download:resourcepack:test', context);
  assert.equal(result.success, true);
  assert.deepEqual(released, [packPath]);
  assert.equal(fs.existsSync(packPath), false);
  assert.equal(fs.existsSync(path.join(context.resourcepacksDir, 'Pack-2', 'pack.mcmeta')), true);
  assert.equal(packState.isContentPackSelected(context.gameDir, 'resourcepack', 'Pack'), false);
  assert.equal(packState.isContentPackSelected(context.gameDir, 'resourcepack', 'Pack-2'), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(nrcPath, 'utf8'))._meta.perVersion.modern.resourcePacks, ['file/Pack-2']);
});

test('local ZIPs and folders can be disabled, rediscovered, reenabled and removed', async t => {
  const context = fixture(t);
  let running = false;
  const engine = createModsEngine({ configDir: context.gameDir, getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId, isMinecraftRunning: () => running,
    fetchImpl: async () => { throw Error('Unexpected network request'); }, logger: quiet });
  for (const name of ['Folder', 'Archive.zip']) {
    const packPath = path.join(context.resourcepacksDir, name);
    if (name === 'Folder') unpacked(packPath); else fs.writeFileSync(packPath, 'zip payload');
    fs.writeFileSync(path.join(context.gameDir, 'options.txt'), `resourcePacks:${JSON.stringify(['vanilla', `file/${name}`])}\n`);
    assert.equal((await engine.setInstalledModEnabled(`file:${packPath}`, false)).success, true);
    assert.equal(fs.existsSync(`${packPath}.disabled`), true);
    assert.equal(packState.isContentPackSelected(context.gameDir, 'resourcepack', name), false);
    const { sandbox } = inventory(context);
    assert.ok((await sandbox.listDownloadablePackFilesRecursive(context.resourcepacksDir)).includes(`${packPath}.disabled`));
    assert.equal((await engine.setInstalledModEnabled(`file:${packPath}.disabled`, true)).success, true);
    assert.equal(fs.existsSync(packPath), true);
    assert.equal(fs.existsSync(`${packPath}.disabled`), false);
    running = true;
    assert.equal((await engine.removeInstalledMod(`file:${packPath}`)).success, true);
    assert.equal(fs.existsSync(packPath), false);
    running = false;
  }
  const modPath = path.join(context.modsDir, 'example.jar');
  fs.writeFileSync(modPath, 'mod');
  running = true;
  assert.equal((await engine.removeInstalledMod(`file:${modPath}`)).success, false);
  assert.equal(fs.existsSync(modPath), true);
});

test('cached inventory unlocks after Minecraft exits and updates after Iris selection changes', async t => {
  const context = fixture(t);
  let running = true;
  let scans = 0;
  const engine = createModsEngine({ configDir: context.gameDir, getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId, isMinecraftRunning: () => running,
    getInstalledDownloadableModrinthEntries: async () => { scans++; return [{ id: 'test', itemType: 'shader', path: context.shaderpacksDir, canDelete: !running }]; },
    fetchImpl: async () => { throw Error('Unexpected network request'); }, logger: quiet });
  const read = () => engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  assert.equal((await read())[0].canDelete, false);
  running = false;
  assert.equal((await read())[0].canDelete, true);
  fs.mkdirSync(path.join(context.gameDir, 'config'));
  fs.writeFileSync(path.join(context.gameDir, 'config/iris.properties'), 'enableShaders=true\nshaderPack=New.zip\n');
  await read();
  assert.equal(scans, 3);
});

test('Iris active shaders stay locked while inactive shaders can be removed', async t => {
  const context = fixture(t);
  fs.mkdirSync(path.join(context.gameDir, 'config'));
  fs.writeFileSync(path.join(context.gameDir, 'config/iris.properties'), 'enableShaders=true\nshaderPack=Active.zip\n');
  const state = { downloads: { resourcepack: {}, shader: {} } };
  for (const name of ['Active', 'Inactive']) {
    const packPath = path.join(context.shaderpacksDir, `${name}.zip`);
    fs.writeFileSync(packPath, 'shader archive');
    state.downloads.shader[`global:${name}`] = { projectId: name, path: packPath, fileName: `${name}.zip` };
  }
  const { sandbox, runtime } = inventory(context, state);
  runtime.locked = true;
  const blocked = await sandbox.removeDownloadableModrinthEntry('download:shader:Active', context);
  assert.equal(blocked.success, false);
  assert.equal(fs.existsSync(path.join(context.shaderpacksDir, 'Active.zip')), true);
  assert.equal((await sandbox.removeDownloadableModrinthEntry('download:shader:Inactive', context)).success, true);
  assert.equal(fs.existsSync(path.join(context.shaderpacksDir, 'Inactive.zip')), false);
});

test('renderer refreshes icons and deletion permissions even when filenames and timestamps stay the same', async () => {
  const renderer = readSplitSource(path.join(__dirname, '..', 'app.js'));
  const start = renderer.indexOf('  async loadMods(options = {})');
  const method = renderer.slice(start, renderer.indexOf('\n  preloadImageAsset(', start));
  let entries = [{ id: 'pack', path: 'pack.zip', lastUpdated: 'unchanged', enabled: true, iconUrl: '', canDelete: false }];
  const sandbox = { document: { getElementById: () => null }, console,
    window: { electronAPI: { getMods: async () => entries } } };
  const loader = vm.runInNewContext(`new (class { ${method} })()`, sandbox);
  Object.assign(loader, { mods: [], loadingManager: { run: (_key, worker) => worker() },
    getActivePack: () => null, getActiveContextVersionId: () => 'fabric-test',
    getInstalledModProjectIdsFromLoadedMods: () => [],
    setInstalledModProjectIds() {}, updateModsCount() {}, updateRemoveIncompatibleModsButton() {},
    updateModCompatibilityUI() {}, renderModrinthResults() {}, updatePackContextUI() {}, updateModsCheckStatus() {} });
  const rendered = [];
  loader.renderMods = () => rendered.push({ icon: loader.mods[0].iconUrl, canDelete: loader.mods[0].canDelete });
  await loader.loadMods();
  entries = [{ ...entries[0], iconUrl: 'local-icon', canDelete: true }];
  await loader.loadMods({ verifyOnly: true });
  assert.deepEqual(rendered, [{ icon: '', canDelete: false }, { icon: 'local-icon', canDelete: true }]);
});
