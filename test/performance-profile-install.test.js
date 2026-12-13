'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const createModsEngine = require('../src/core/mods-engine');
const createBundle = require('../src/core/x-client-performance-bundle');
const { readZipEntry } = require('../src/core/zip-entry-reader');
const root = path.join(__dirname, '..');
const requiredDir = path.join(root, 'assets/required-mods');

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'performance-profile-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  const context = { type: 'global', loader: 'fabric', loaderVersion: '0.20.1',
    versionId: 'fabric-loader-0.20.1-1.14', minecraftVersion: '1.14',
    modsDir: path.join(directory, 'mods'), libraryDir: path.join(directory, 'library'),
    stateFile: path.join(directory, 'state.json'), ...options };
  const bundle = createBundle(requiredDir);
  const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId, requiredBundledMods: [bundle],
    logger: { info() {}, warn() {}, error() {} },
    fetchImpl: async () => { throw new Error('Bundled performance installation must not download anything'); } });
  return { context, bundle, engine, target: path.join(context.modsDir, bundle.fileName) };
}

test('packaged performance assets match their exact Minecraft version and release checksum', () => {
  const bundle = createBundle(requiredDir);
  const catalog = JSON.parse(fs.readFileSync(path.join(requiredDir, 'x-client-performance/catalog.json'), 'utf8'));
  assert.equal(catalog.version, require('../mods/x-client-performance/package.json').version);
  const release = require('../mods/x-client-performance/ports.json');
  assert.deepEqual(catalog.ports, release.ports.map(({ minecraft, artifact, sha256 }) => ({ minecraft, artifact, sha256 })));
  for (const port of catalog.ports) {
    const file = bundle.assetPathByMinecraftVersion[port.minecraft];
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), port.sha256);
    const metadata = JSON.parse(readZipEntry(file, 'fabric.mod.json').toString('utf8'));
    assert.equal(metadata.id, 'x-client-performance');
    assert.equal(metadata.version, catalog.version);
    assert.equal(metadata.depends.minecraft, port.minecraft);
  }
  assert.equal(bundle.assetPathByMinecraftVersion['1.13.2'], undefined);
  assert.ok(bundle.assetPathByMinecraftVersion[release.latestRelease]);
});

test('standard profile automatically installs and replaces performance with the exact version', async t => {
  const { engine, context, bundle, target } = fixture(t);
  await engine.syncManagedModsForVersion(context.versionId);
  assert.deepEqual(fs.readFileSync(target), fs.readFileSync(bundle.assetPathByMinecraftVersion['1.14']));
  context.minecraftVersion = '26.3'; context.versionId = 'fabric-loader-0.20.1-26.3';
  await engine.syncManagedModsForVersion(context.versionId);
  assert.deepEqual(fs.readFileSync(target), fs.readFileSync(bundle.assetPathByMinecraftVersion['26.3']));
  assert.equal((await engine.setInstalledModEnabled('project:x-client-performance', false)).success, true);
  await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true });
  assert.equal(fs.existsSync(target), false, 'automatic installation must respect the disabled state');
});

for (const [name, options, installed] of [
  ['plain Fabric profile', { type: 'pack' }, false],
  ['standard mods alone', { type: 'pack', installStandardMods: true }, false],
  ['X-Client checkbox alone', { type: 'pack', installXClientPerformance: true }, true],
  ['both checkboxes', { type: 'pack', installStandardMods: true, installXClientPerformance: true }, true],
  ['Vanilla profile', { type: 'pack', loader: 'vanilla', installXClientPerformance: true }, false]
]) test(`performance selection is independent for ${name}`, async t => {
  const { engine, context, target } = fixture(t, options);
  await engine.syncManagedModsForVersion(context.versionId);
  assert.equal(fs.existsSync(target), installed);
  if (installed) {
    const entry = (await engine.getInstalledMods(context.versionId, { skipManagedSync: true })).find(mod => mod.projectId === 'x-client-performance');
    assert.equal(entry.canDisable, true);
  }
});

test('explicitly empty bundled description clears previously cached tool text', async t => {
  const { engine, context, bundle } = fixture(t);
  bundle.description = 'Old admin tools description';
  await engine.syncManagedModsForVersion(context.versionId);
  bundle.description = '';
  await engine.syncManagedModsForVersion(context.versionId);
  const state = JSON.parse(fs.readFileSync(context.stateFile, 'utf8'));
  assert.equal(state.projects['x-client-performance'].description, '');
});

test('both existing X-Client jars omit the mod description', () => {
  for (const version of ['26.2', '26.3']) {
    const metadata = JSON.parse(readZipEntry(path.join(requiredDir, `x-launcher-menu-${version}.jar`), 'fabric.mod.json').toString('utf8'));
    assert.equal(Object.hasOwn(metadata, 'description'), false);
  }
});
