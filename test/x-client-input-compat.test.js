'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const projectRoot = path.join(__dirname, '..');
const partsDir = path.join(projectRoot, 'scripts', 'build-x-launcher-menu-mod.parts');
const source = fs.readdirSync(partsDir)
  .filter((name) => name.endsWith('.jsfrag'))
  .sort()
  .map((name) => fs.readFileSync(path.join(partsDir, name), 'utf8'))
  .join('');

test('X Client GUI uses version-native mouse and keyboard input constants', () => {
  assert.match(source, /event\.button\(\) == InputConstants\.MOUSE_BUTTON_LEFT/u);
  assert.match(source, /event\.key\(\) == InputConstants\.KEY_ESCAPE/u);
  assert.match(source, /private static final int MOD_SHIFT = InputConstants\.MOD_SHIFT/u);
  assert.match(source, /moduleKeyCodeSnapshots\[index\] == keyCodeSnapshot/u);
  assert.doesNotMatch(source, /event\.button\(\) == 0/u);
});

test('Minecraft 26.3 adapts renamed super-key constants without changing 26.2 source', () => {
  assert.match(source, /minecraftVersion !== '26\.3'/u);
  assert.match(source, /replaceAll\('InputConstants\.KEY_LSUPER', 'InputConstants\.KEY_LGUI'\)/u);
  assert.match(source, /replaceAll\('InputConstants\.KEY_RSUPER', 'InputConstants\.KEY_RGUI'\)/u);
});
