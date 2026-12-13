'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const rendererSource = readSplitSource(path.join(__dirname, '..', 'app.js'));

test('both version selectors retain the installed loader version absent from the catalog', () => {
  const Launcher = new Function(rendererSource.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();
  const previousDocument = global.document;
  const options = [];
  const main = { innerHTML: '', appendChild(option) { options.push(option); } };
  const mods = { innerHTML: '', classList: { remove() {} } };
  global.document = { getElementById: id => id === 'version-select' ? main : mods, createElement: () => ({}) };
  try {
    for (const pack of [null, { versionId: 'fabric-loader-0.20.1-26.2' }]) {
      options.length = 0;
      const launcher = Object.assign(Object.create(Launcher.prototype), {
        availableVersions: [{ id: 'fabric-loader-0.20.2-26.3', minecraftVersion: '26.3', standardSupported: true }],
        selectedVersionId: 'fabric-loader-0.20.1-26.2', getActivePack: () => pack, escapeHtml: String
      });
      launcher.renderVersionOptions();
      launcher.renderModsProfileVersionSelect();
      assert.equal(options.find(option => option.selected)?.value, 'fabric-loader-0.20.1-26.2');
      assert.match(mods.innerHTML, /value="fabric-loader-0.20.1-26.2" selected>26.2/);
    }
  } finally { global.document = previousDocument; }
});

test('custom profile names remain unchanged across version changes and localization', () => {
  const Launcher = new Function(rendererSource.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();
  const previousDocument = global.document;
  const select = { innerHTML: '', disabled: false };
  global.document = { getElementById: () => select };
  const pack = { id: 'mine', name: 'Launcher-Standard', versionId: '26.2' };
  const launcher = Object.assign(Object.create(Launcher.prototype), {
    packsConfig: { activePackId: 'mine', packs: [pack] },
    localizeText: text => `Translated ${text}`, escapeHtml: String
  });
  try {
    launcher.renderStartPackSelect();
    const before = select.innerHTML;
    pack.versionId = '26.3';
    launcher.renderStartPackSelect();
    assert.equal(select.innerHTML, before);
    assert.match(before, /value="mine" translate="no" selected>Launcher-Standard<\/option>/);
    assert.match(before, /Translated Launcher-Standard/);
    assert.doesNotMatch(before, /26\.2|26\.3/);
  } finally { global.document = previousDocument; }
});

test('Modrinth context status is localized synchronously and uses natural English', () => {
  const updater = rendererSource.slice(
    rendererSource.indexOf('  updateModrinthSearchStatus(customText'),
    rendererSource.indexOf('\n  formatDownloads(', rendererSource.indexOf('  updateModrinthSearchStatus(customText'))
  );

  assert.match(updater, /statusEl\.textContent = this\.localizeText\(customText\)/u);
  assert.match(updater, /statusEl\.textContent = this\.localizeText\(modpackVersionLabel/u);
  assert.match(updater, /statusEl\.textContent = this\.localizeText\(versionLabel/u);
  assert.match(rendererSource, /'Searching for \$1 for \$2 with Fabric \$3\.'/u);
  assert.doesNotMatch(rendererSource, /'Searches \$1 for \$2 on Fabric \$3\.'/u);
});
