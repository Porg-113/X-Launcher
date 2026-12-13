const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readSplitSource = require('./read-split-source');
const {
  reconcileSelectedResourcePacks,
  parseStringList
} = require('../src/core/content-pack-state');

function readOption(gameDir, name) {
  const content = fs.readFileSync(path.join(gameDir, 'options.txt'), 'utf8');
  return parseStringList(content.match(new RegExp(`^${name}:(.*)$`, 'mu'))?.[1] || '');
}

test('launch removes false compatibility exceptions and retains only actual format mismatches', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-pack-first-start-'));
  fs.writeFileSync(path.join(gameDir, 'options.txt'), [
    'resourcePacks:["vanilla","file/Compatible.zip","file/Older.zip"]',
    'incompatibleResourcePacks:["file/Compatible.zip","file/Older.zip","file/Deleted.zip"]',
    'renderDistance:12'
  ].join('\n'));
  reconcileSelectedResourcePacks(gameDir, ['Compatible.zip', 'Older.zip'], ['Older.zip']);
  assert.deepEqual(readOption(gameDir, 'resourcePacks'), ['vanilla', 'file/Compatible.zip', 'file/Older.zip']);
  assert.deepEqual(readOption(gameDir, 'incompatibleResourcePacks'), ['file/Older.zip']);
  assert.equal(reconcileSelectedResourcePacks(gameDir, ['Compatible.zip', 'Older.zip'], ['Older.zip']).changed, false);
  assert.match(fs.readFileSync(path.join(gameDir, 'options.txt'), 'utf8'), /renderDistance:12/u);
});

test('launch preserves the saved order and leaves other installed packs unselected', () => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-pack-activate-'));
  const optionsPath = path.join(gameDir, 'options.txt');
  const previous = ['file/Chosen.zip', 'file/second.zip', 'file/Chosen.zip', 'file/Missing.zip'];
  fs.writeFileSync(optionsPath, `resourcePacks:${JSON.stringify(previous)}\nrenderDistance:12\n`);

  const result = reconcileSelectedResourcePacks(gameDir, [
    'Chosen.zip', 'second.zip', 'New Pack.zip', 'Another.zip', 'new pack.ZIP'
  ]);

  assert.deepEqual(result.selected, ['vanilla', 'file/Chosen.zip', 'file/second.zip']);
  assert.deepEqual(readOption(gameDir, 'resourcePacks'), [
    'vanilla', 'file/Chosen.zip', 'file/second.zip'
  ]);
  assert.match(fs.readFileSync(optionsPath, 'utf8'), /renderDistance:12/u);
  assert.equal(reconcileSelectedResourcePacks(gameDir, [
    'Chosen.zip', 'second.zip', 'New Pack.zip', 'Another.zip', 'new pack.ZIP'
  ]).changed, false);
});

test('profiles keep independent resource-pack selections', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-pack-profiles-'));
  const profileA = path.join(root, 'profile-a');
  const profileB = path.join(root, 'profile-b');
  fs.mkdirSync(profileA);
  fs.mkdirSync(profileB);
  fs.writeFileSync(path.join(profileA, 'options.txt'), 'resourcePacks:["vanilla","file/Old.zip"]\n');
  fs.writeFileSync(path.join(profileB, 'options.txt'), 'resourcePacks:["vanilla","file/New.zip"]\n');

  reconcileSelectedResourcePacks(profileA, ['Old.zip', 'New.zip'], ['Old.zip']);
  reconcileSelectedResourcePacks(profileB, ['Old.zip', 'New.zip'], []);

  assert.deepEqual(readOption(profileA, 'incompatibleResourcePacks'), ['file/Old.zip']);
  assert.deepEqual(readOption(profileB, 'incompatibleResourcePacks'), []);
  assert.deepEqual(readOption(profileA, 'resourcePacks'), ['vanilla', 'file/Old.zip']);
  assert.deepEqual(readOption(profileB, 'resourcePacks'), ['vanilla', 'file/New.zip']);
});

test('a pack deselected in Minecraft stays deselected across subsequent launches', t => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-pack-deselected-'));
  t.after(() => fs.rmSync(gameDir, { recursive: true, force: true }));
  const optionsPath = path.join(gameDir, 'options.txt');
  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla","file/A.zip","file/B.zip"]\nincompatibleResourcePacks:[]\n');
  reconcileSelectedResourcePacks(gameDir, ['A.zip', 'B.zip'], []);
  // Minecraft saves the user's changed selection when leaving its pack menu.
  fs.writeFileSync(optionsPath, 'resourcePacks:["vanilla","continuity:default","file/B.zip"]\nincompatibleResourcePacks:[]\n');
  for (let launch = 0; launch < 2; launch++) {
    reconcileSelectedResourcePacks(gameDir, ['A.zip', 'B.zip', 'New.zip'], ['A.zip']);
    assert.deepEqual(readOption(gameDir, 'resourcePacks'), ['vanilla', 'continuity:default', 'file/B.zip']);
    assert.deepEqual(readOption(gameDir, 'incompatibleResourcePacks'), []);
  }
});

test('empty or missing saved selections never equip installed packs', t => {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-pack-no-selection-'));
  t.after(() => fs.rmSync(gameDir, { recursive: true, force: true }));
  const optionsPath = path.join(gameDir, 'options.txt');
  for (const initial of [null, 'renderDistance:12\n', 'resourcePacks:[]\n']) {
    if (initial === null) fs.rmSync(optionsPath, { force: true });
    else fs.writeFileSync(optionsPath, initial);
    reconcileSelectedResourcePacks(gameDir, ['Installed.zip'], ['Installed.zip']);
    assert.deepEqual(readOption(gameDir, 'resourcePacks'), ['vanilla']);
    assert.deepEqual(readOption(gameDir, 'incompatibleResourcePacks'), []);
  }
});

test('launcher validates local packs, keeps invalid archives out, and never version-deletes packs', () => {
  const mainSource = readSplitSource(path.join(__dirname, '..', 'src', 'main.js'));
  assert.match(mainSource, /function inspectResourcePack\(resourcePackPath\)/u);
  assert.match(mainSource, /pack\.mcmeta enthält ungültiges JSON/u);
  assert.match(mainSource, /ungültiges ZIP-Archiv/u);
  assert.match(mainSource, /strictMinecraftVersion: normalizedProjectType !== 'resourcepack'/u);
  assert.doesNotMatch(mainSource, /removeIncompatibleContentPacksForLaunch/u);
  assert.match(mainSource, /Resource-pack preflight found invalid packs; continuing launch/u);
  assert.match(mainSource, /restoreSelectedResourcePacksFromProfiles\(modContext \|\|/u);
  const launchStart = mainSource.slice(mainSource.indexOf('async function startMinecraftProcess'));
  assert.match(launchStart, /synchronizeProfileSettings\([\s\S]*?restoreSelectedResourcePacksFromProfiles[\s\S]*?prepareSelectedResourcePacksForLaunch[\s\S]*?spawn\(javaPath/u);
  assert.match(mainSource, /removeUnwantedLegacyConsolePack\(launchGameDir\)/u);
  const updateMethod = mainSource.slice(
    mainSource.indexOf('async function updateDownloadableModrinthProjects'),
    mainSource.indexOf('\nfunction getDownloadableModrinthEntryPath')
  );
  assert.match(updateMethod, /normalizedProjectType === 'resourcepack'[\s\S]*?bleibt installiert/u);
  assert.match(updateMethod, /Kept resource pack without a matching Modrinth version/u);
});

test('renderer accepts ZIPs and unpacked packs through the resource-pack drop target', () => {
  const rendererSource = readSplitSource(path.join(__dirname, '..', 'app.js'));
  const mainSource = readSplitSource(path.join(__dirname, '..', 'src', 'main.js'));
  const preloadSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  assert.match(rendererSource, /this\.modsViewType === 'resourcepack'[\s\S]*?importDroppedResourcePacks/u);
  assert.match(rendererSource, /ZIP-Dateien und entpackte Pack-Ordner/u);
  assert.match(rendererSource, /typeConfig\.value === 'modpack' \|\| typeConfig\.value === 'resourcepack'/u);
  assert.match(rendererSource, /Suche Ressourcenpakete für alle Minecraft-Versionen/u);
  assert.match(mainSource, /currentProjectType !== 'resourcepack'[\s\S]*?entry\?\.minecraftVersion/u);
  assert.match(preloadSource, /import-dropped-resource-packs/u);
});
