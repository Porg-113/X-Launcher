'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('X Client menu search accepts text and searches every module field across tabs', () => {
  assert.match(source, /searchInputBox\.charTyped\(event\)/u);
  assert.match(source, /appendSearchKey\(event\.key\(\)\)/u);
  assert.match(source, /searchFocused && event\.isAllowedChatCharacter\(\)/u);
  assert.match(source, /appendSearchText\(Minecraft\.getInstance\(\)\.keyboardHandler\.getClipboard\(\)\)/u);
  assert.match(source, /event\.key\(\) == InputConstants\.KEY_F/u);
  assert.match(source, /if \(query\.isEmpty\(\)\) return matchesActiveTab\(module\)/u);
  assert.match(source, /normalize\(module\.description\)\.contains\(query\)/u);
  assert.match(source, /Character\.isISOControl\(codePoint\)/u);
  assert.match(source, /"KEINE TREFFER"/u);
});
