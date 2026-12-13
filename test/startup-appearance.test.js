'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'app.js'))
  .replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;');
const Launcher = new Function(source)();

test('opening Home loads the skin and adaptive color without visiting Skins in either performance mode', async () => {
  const previousDocument = global.document;
  const previousWindow = global.window;
  const element = { classList: { add() {}, remove() {} } };
  global.document = { body: element, getElementById: (id) => id === 'clear-skin-btn' ? null : element };
  try {
    for (const lowPerformanceMode of [false, true]) {
      let skinReads = 0, capeReads = 0, headUpdates = 0, themeUpdates = 0;
      const skin = { previewDataUrl: 'data:image/png;base64,test' };
      global.window = { electronAPI: { getSkinConfig: async () => {
        skinReads++;
        return { success: true, activeSkin: skin };
      } } };
      const launcher = Object.assign(Object.create(Launcher.prototype), {
        user: { uuid: 'test-account' }, lowPerformanceMode,
        loadedSections: new Set(), sectionLoadPromises: new Map(),
        skinColorSyncEnabled: true, skinColorRequestId: 0,
        updateUsernameDisplays() {}, scheduleScrollFadeUpdate() {}, startAnonymousStats() {},
        loadHostingCapabilities: async () => {},
        loadCapeConfig: async () => { capeReads++; },
        renderSkinLibrary() {}, updateSkinColorSettingUI() {},
        updateSkinHeads: async (active) => { assert.equal(active, skin); headUpdates++; },
        extractPrimaryColorFromSkin: async () => '#aabbcc',
        applyTheme() { themeUpdates++; }
      });
      launcher.showMainScreen();
      launcher.showMainScreen();
      await launcher.sectionLoadPromises.get('skins');
      assert.equal(skinReads, 1);
      assert.equal(capeReads, 1);
      assert.equal(headUpdates, 1);
      assert.equal(launcher.skinPrimaryColor, '#aabbcc');
      assert.equal(themeUpdates, 1);
      assert.equal(launcher.loadedSections.has('skins'), true);
      await launcher.ensureSectionDataLoaded('skins');
      assert.equal(skinReads, 1, 'opening the Skins tab must reuse the startup load');
    }
  } finally {
    global.document = previousDocument;
    global.window = previousWindow;
  }
});
