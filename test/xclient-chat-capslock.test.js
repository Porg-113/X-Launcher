'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('opening Minecraft chat disables Caps Lock without changing normal chat input', () => {
  assert.match(source, /'dev\/xlauncher\/client\/CapsLockController\.java'/u);
  assert.match(source, /getLockingKeyState\(KeyEvent\.VK_CAPS_LOCK\)/u);
  assert.match(source, /setLockingKeyState\(KeyEvent\.VK_CAPS_LOCK, false\)/u);
  assert.doesNotMatch(source, /new Robot\(\)|robot\.keyPress/u);
  assert.match(source, /@Inject\(method = "init", at = @At\("HEAD"\), require = 1\)/u);
  assert.match(source, /CapsLockController\.disable\(\);/u);
  assert.match(source, /catch \(UnsupportedOperationException \| SecurityException ignored\)/u);
});
