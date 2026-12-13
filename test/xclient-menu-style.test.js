'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('X Client menu keeps its shapes and neutral palette with a live launcher accent', () => {
  assert.ok((source.match(/private static final class LauncherTheme \{/gu) || []).length >= 2);
  assert.match(source, /private static final int BACKGROUND = 0x101010;/u);
  assert.match(source, /private static final int BUTTON = 0x202020;/u);
  assert.match(source, /private static final int BORDER = 0x555555;/u);
  assert.match(source, /private static final int HOVER = 0x5A5A5A;/u);
  assert.match(source, /private static final int TEXT = 0xE0E0E0;/u);
  assert.match(source, /static int accent\(\) \{ return dev\.xlauncher\.client\.LauncherTheme\.accent\(\); \}/u);
  assert.match(source, /int background = active \? LauncherTheme\.accentArgb\(235\)/u);
  assert.match(source, /for \(int dot = 0; dot < 3; dot\+\+\)/u);
  assert.match(source, /static boolean isLightMode\(\) \{ return false; \}/u);
});

test('X Client menu controls are square and do not animate', () => {
  assert.match(source, /private static void roundedFill\(GuiGraphicsExtractor graphics,[\s\S]*?graphics\.fill\(x, y, x \+ w, y \+ h, color\);\n  \}/u);
  assert.match(source, /private static void roundedFill\(class_332 graphics,[\s\S]*?graphics\.method_25294\(x, y, x \+ w, y \+ h, color\);\n  \}/u);
  assert.ok((source.match(/private float openProgress\(\) \{\s*return 1\.0F;/gu) || []).length >= 2);
  assert.ok((source.match(/private int pulseAlpha\(int amount\) \{\s*return 0;/gu) || []).length >= 2);
});

test('HUD elements inherit the fixed menu palette by default', () => {
  assert.match(source, /MENU_DEFAULT_TEXT = 0xE0E0E0;/u);
  assert.match(source, /MENU_DEFAULT_ELEMENT = 0x555555;/u);
  assert.match(source, /resolve\("overlay\." \+ id \+ "\.rest", MENU_DEFAULT_ELEMENT\)/u);
  assert.doesNotMatch(source, /resolve\("overlay\." \+ id \+ "\.rest", LauncherTheme\.accent\(\)\)/u);
});
