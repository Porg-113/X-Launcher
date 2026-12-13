'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.join(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');

test('profile creation offers Fabric API only or all standard mods', () => {
  const html = read('index.html');
  const renderer = [
    read(path.join('app.parts', 'part-01.jsfrag')),
    read(path.join('app.parts', 'part-03.jsfrag'))
  ].join('\n');
  const preload = read(path.join('src', 'preload.js'));
  const mainSource = [
    read(path.join('src', 'main.parts', 'part-01.jsfrag')),
    read(path.join('src', 'main.parts', 'part-02.jsfrag'))
  ].join('\n');

  assert.match(html, /id="pack-install-standard-mods" type="checkbox"/u);
  assert.match(html, /Alle Standard-Mods installieren|Install all default mods/u);
  assert.match(html, /Ohne Zusatzoptionen wird nur die Fabric API installiert\.|Without extra options, only Fabric API is installed\./u);
  assert.match(html, /id="pack-install-x-client" type="checkbox"/u);
  assert.match(html, /<strong>X-Client<\/strong>/u);
  assert.match(renderer, /createPack\(packName, versionId, installStandardMods, installXClientPerformance\)/u);
  assert.match(preload, /ipcRenderer\.invoke\('create-pack', name, versionId, installStandardMods, installXClientPerformance\)/u);
  assert.match(mainSource, /async function createPack\(name, versionId, installStandardMods = false, installXClientPerformance = false\)/u);
  assert.match(mainSource, /installXClientPerformance: isFabricVersionId\(normalizedVersionId\) && shouldInstallXClientPerformance/u);
  assert.match(mainSource, /installStandardMods: isFabricVersionId\(normalizedVersionId\) && shouldInstallStandardMods/u);
  assert.match(mainSource, /ensureStandardMods: shouldInstallStandardMods/u);
});

test('profile standard mods use the hidden tab with reliable icons and full names', () => {
  const renderer = [
    read(path.join('app.parts', 'part-01.jsfrag')),
    read(path.join('app.parts', 'part-03.jsfrag'))
  ].join('\n');
  const engine = read(path.join('src', 'core', 'mods-engine.js'));
  const styles = read('styles.css');

  assert.match(renderer, /shouldShowHiddenModsTab\(\) \{[\s\S]*?return !activePack \|\| Boolean\(activePack\.installStandardMods\);/u);
  assert.match(renderer, /classList\.toggle\('hidden', !showHiddenTab\)/u);
  assert.match(renderer, /if \(!showHiddenTab && this\.modsViewType === 'hidden'\) \{[\s\S]*?this\.modsViewType = 'mod';/u);
  assert.match(renderer, /nextView === 'hidden' && !this\.shouldShowHiddenModsTab\(\)/u);
  assert.match(engine, /if \(modContext\?\.type === 'pack'\) \{[\s\S]*?if \(!modContext\.installStandardMods\)[\s\S]*?if \(isStandardProject\(projectId, modContext\)\) \{[\s\S]*?return true;/u);
  assert.match(engine, /const useShortStandardName = modContext\?\.type === 'pack'[\s\S]*?isStandardProject\(projectId, modContext\)/u);
  assert.match(engine, /iconUrl: archiveIconUrl \|\| project\.iconUrl \|\| ''/u);
  assert.match(styles, /#mods-list > \.installed-mod-card h4 \{[\s\S]*?white-space: normal;/u);
});

test('profile action menus use the installed-mod menu portal', () => {
  const renderer = [
    read(path.join('app.parts', 'part-01.jsfrag')),
    read(path.join('app.parts', 'part-03.jsfrag'))
  ].join('\n');
  const styles = read('styles.css');

  assert.match(renderer, /installed-mod-menu pack-action-menu hidden/u);
  assert.match(renderer, /data-pack-action="menu"/u);
  assert.match(renderer, /event\.target\.closest\('\.pack-action-menu\.is-portal'\)/u);
  assert.match(styles, /\.pack-action-menu \{[\s\S]*?width: 168px;[\s\S]*?min-width: 0;/u);
});

test('profiles have no settings clipboard controls or IPC endpoints', () => {
  const renderer = require('./read-split-source')(path.join(projectRoot, 'app.js'));
  const main = require('./read-split-source')(path.join(projectRoot, 'src/main.js'));
  const preload = read('src/preload.js');
  for (const source of [renderer, main, preload]) {
    assert.doesNotMatch(source, /copyProfileSettings|pasteProfileSettings|settingsClipboardAvailable|copy-profile-settings|paste-profile-settings/);
  }
});
