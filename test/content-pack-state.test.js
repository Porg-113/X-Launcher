'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { watchContentPackSelection } = require('../src/core/content-pack-state');
const os = require('node:os');
const path = require('node:path');
const {
  isContentPackSelected,
  migrateContentPackSelection,
  migrateResourcePackSelection,
  removeUnwantedLegacyConsolePack,
  migrateShaderPackSelection
} = require('../src/core/content-pack-state');

test('resource pack selection follows an updated ZIP filename', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-pack-state-'));
  const optionsPath = path.join(gameDir, 'options.txt');
  fs.writeFileSync(optionsPath, [
    'resourcePacks:["vanilla","file/Pack-1.0.zip"]',
    'incompatibleResourcePacks:["file/Pack-1.0.zip"]',
    'renderDistance:12'
  ].join('\n'));

  const result = migrateResourcePackSelection(gameDir, 'Pack-1.0.zip', 'Pack-2.0.zip');
  const content = fs.readFileSync(optionsPath, 'utf8');

  assert.equal(result.selected, true);
  assert.match(content, /resourcePacks:\["vanilla","file\/Pack-2\.0\.zip"\]/u);
  assert.match(content, /incompatibleResourcePacks:\["file\/Pack-2\.0\.zip"\]/u);
  assert.doesNotMatch(content, /Pack-1\.0/u);
});

test('updating one pack preserves the exact selection and priority of every other pack', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-pack-priority-'));
  const optionsPath = path.join(gameDir, 'options.txt');
  const selected = ['vanilla', 'file/Legacy Console.zip', 'file/High.zip', 'file/Old.zip', 'file/Low.zip'];
  fs.writeFileSync(optionsPath, `resourcePacks:${JSON.stringify(selected)}\nincompatibleResourcePacks:[]\n`);

  migrateResourcePackSelection(gameDir, 'Old.zip', 'Updated.zip');

  const saved = fs.readFileSync(optionsPath, 'utf8').match(/^resourcePacks:(.*)$/mu)?.[1] || '';
  assert.deepEqual(JSON.parse(saved), ['vanilla', 'file/Legacy Console.zip', 'file/High.zip', 'file/Updated.zip', 'file/Low.zip']);
});

test('removing an incompatible resource pack also removes stale option entries', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-pack-remove-'));
  const optionsPath = path.join(gameDir, 'options.txt');
  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla","file/Old.zip"]\nincompatibleResourcePacks:[]\n');

  migrateContentPackSelection(gameDir, 'resourcepack', 'Old.zip', '');

  assert.match(fs.readFileSync(optionsPath, 'utf8'), /resourcePacks:\["vanilla"\]/u);
});

test('shader selection follows updates and is disabled when removed', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shader-pack-state-'));
  const optionsPath = path.join(gameDir, 'optionsshaders.txt');
  fs.writeFileSync(optionsPath, 'shaderPack:Shader-1.zip\nshadowDistance:128\n');

  migrateShaderPackSelection(gameDir, 'Shader-1.zip', 'Shader-2.zip');
  assert.match(fs.readFileSync(optionsPath, 'utf8'), /^shaderPack:Shader-2\.zip/mu);

  migrateShaderPackSelection(gameDir, 'Shader-2.zip', '');
  assert.match(fs.readFileSync(optionsPath, 'utf8'), /^shaderPack:OFF/mu);
});

test('detects only the currently selected resource pack', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-pack-active-'));
  fs.writeFileSync(path.join(gameDir, 'options.txt'), 'resourcePacks:["vanilla","file/Active.zip"]\n');

  assert.equal(isContentPackSelected(gameDir, 'resourcepack', 'Active.zip'), true);
  assert.equal(isContentPackSelected(gameDir, 'resourcepack', 'Unused.zip'), false);
});

test('removes the unwanted Controlify Legacy Console pack without changing other priority', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-pack-legacy-console-'));
  const optionsPath = path.join(gameDir, 'options.txt');
  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla","file/High.zip","controlify:legacy_console","file/Low.zip"]\n');

  const result = removeUnwantedLegacyConsolePack(gameDir);

  assert.equal(result.changed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(optionsPath, 'utf8').match(/^resourcePacks:(.*)$/mu)[1]), [
    'vanilla', 'file/High.zip', 'file/Low.zip'
  ]);
});

test('detects only the currently selected shader pack', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shader-pack-active-'));
  fs.writeFileSync(path.join(gameDir, 'optionsshaders.txt'), 'shaderPack:Active-Shader.zip\n');

  assert.equal(isContentPackSelected(gameDir, 'shader', 'Active-Shader.zip'), true);
  assert.equal(isContentPackSelected(gameDir, 'shader', 'Unused-Shader.zip'), false);
});

test('Iris selection is authoritative over stale OptiFine settings and follows rename/removal', t => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iris-pack-state-'));
  t.after(() => fs.rmSync(gameDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(gameDir, 'config'));
  const irisPath = path.join(gameDir, 'config', 'iris.properties');
  fs.writeFileSync(irisPath, 'enableShaders=true\nshaderPack=\\u00a7Dark\\ UI.zip\nshadowDistance=8\n');
  fs.writeFileSync(path.join(gameDir, 'optionsshaders.txt'), 'shaderPack:Unused.zip\n');
  assert.equal(isContentPackSelected(gameDir, 'shader', '§Dark UI.zip'), true);
  assert.equal(isContentPackSelected(gameDir, 'shader', 'Unused.zip'), false);
  migrateShaderPackSelection(gameDir, '§Dark UI.zip', '§New UI.zip');
  assert.equal(isContentPackSelected(gameDir, 'shader', '§New UI.zip'), true);
  assert.match(fs.readFileSync(irisPath, 'utf8'), /enableShaders=true/u);
  migrateShaderPackSelection(gameDir, '§New UI.zip', '');
  assert.equal(isContentPackSelected(gameDir, 'shader', '§New UI.zip'), false);
  assert.match(fs.readFileSync(irisPath, 'utf8'), /enableShaders=false/u);
  assert.match(fs.readFileSync(irisPath, 'utf8'), /shadowDistance=8/u);
});

test('pack selection changes are detected across saves, atomic replacement and new Iris settings', async t => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-selection-watch-'));
  const optionsPath = path.join(gameDir, 'options.txt');
  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla","file/Active.zip"]\nfov:70\n');
  const changes = [];
  const watcher = watchContentPackSelection(gameDir, filePath => {
    changes.push({ filePath, selected: isContentPackSelected(gameDir, 'resourcepack', 'Active.zip') });
  });
  t.after(() => {
    watcher.close();
    fs.rmSync(gameDir, { recursive: true, force: true });
  });
  const waitForChange = async count => {
    for (let attempt = 0; attempt < 40 && changes.length < count; attempt += 1) await delay(50);
    assert.equal(changes.length, count);
  };

  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla","file/Active.zip"]\nfov:90\n');
  await delay(450);
  assert.equal(changes.length, 0, 'unrelated settings do not trigger content scans');

  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla"]\nfov:90\n');
  await waitForChange(1);
  assert.equal(changes[0].selected, false, 'deselected packs can be unlocked immediately');

  const replacement = path.join(gameDir, 'options.tmp');
  fs.writeFileSync(replacement, 'resourcePacks:["vanilla","file/Active.zip"]\n');
  fs.renameSync(replacement, optionsPath);
  await waitForChange(2);
  assert.equal(changes[1].selected, true);

  fs.mkdirSync(path.join(gameDir, 'config'));
  const irisPath = path.join(gameDir, 'config', 'iris.properties');
  fs.writeFileSync(irisPath, 'enableShaders=true\nshaderPack=Bliss.zip\n');
  await waitForChange(3);
  assert.equal(changes[2].filePath, irisPath);
  assert.equal(isContentPackSelected(gameDir, 'shader', 'Bliss.zip'), true);

  fs.writeFileSync(irisPath, 'enableShaders=false\nshaderPack=Bliss.zip\n');
  await waitForChange(4);
  assert.equal(isContentPackSelected(gameDir, 'shader', 'Bliss.zip'), false);

  watcher.close();
  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla"]\n');
  await delay(450);
  assert.equal(changes.length, 4, 'profile watcher cleanup stops further notifications');
});

test('a configured Iris shader is not in use while shaders are disabled', t => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'iris-pack-disabled-'));
  t.after(() => fs.rmSync(gameDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(gameDir, 'config'));
  fs.writeFileSync(path.join(gameDir, 'config', 'iris.properties'), 'enableShaders=false\nshaderPack=Bliss.zip\n');
  assert.equal(isContentPackSelected(gameDir, 'shader', 'Bliss.zip'), false);
});
