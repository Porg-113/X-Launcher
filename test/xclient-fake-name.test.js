'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('fake name is persisted and controlled by its own X Client module', () => {
  assert.match(source, /new Module\("fakename", "Fake Name"/u);
  assert.match(source, /fakeNameBase64/u);
  assert.match(source, /MenuModules\.setFakeName\(value\)/u);
  assert.match(source, /setSelectedModuleEnabled\(!editorModules\(\)\[selectedIndex\]\.enabled\)/u);
});

test('fake name only rewrites local display components', () => {
  assert.match(source, /without changing their profile or network packets/u);
  assert.match(source, /LocalDisplayName\.replace\(content\)/u);
  assert.match(source, /LocalDisplayName\.isLocalPlayer\(info\.getProfile\(\)\.id\(\)\)/u);
  assert.match(source, /original = LocalDisplayName\.replace\(original\)/u);
  assert.match(source, /callback\.setReturnValue\(LocalDisplayName\.replace\(callback\.getReturnValue\(\)\)\)/u);
  assert.doesNotMatch(source, /sendChat\([^)]*fakeName|sendCommand\([^)]*fakeName/u);
});

test('fake name editor supports typing, paste, save, and toggle', () => {
  assert.match(source, /new EditBox\(Minecraft\.getInstance\(\)\.font/u);
  assert.match(source, /fakeNameInputBox\.charTyped\(event\)/u);
  assert.match(source, /appendFakeNameKey\(event\.key\(\), keyModifiers\(event\)\)/u);
  assert.match(source, /isFakeNameModuleSelected\(\)/u);
  assert.match(source, /appendFakeNameText\(Minecraft\.getInstance\(\)\.keyboardHandler\.getClipboard\(\)\)/u);
  assert.match(source, /drawFakeNameEditor/u);
  assert.match(source, /submitFakeName\(\)/u);
  assert.match(source, /The server still sees your real name/u);
  assert.match(source, /searchInputBox\.setCentered\(false\)/u);
  assert.match(source, /typed\.matches\("\[A-Za-z0-9_\]"\)/u);
  assert.match(source, /value\.matches\("\[A-Za-z0-9_\]\{3,16\}"\)/u);
  assert.match(source, /fakeNameInputBox\.setMaxLength\(16\)/u);
  assert.doesNotMatch(source, /public void extractBackground\(GuiGraphicsExtractor graphics, int mouseX, int mouseY, float tickDelta\)/u);
  assert.match(source, /graphics\.fill\(0, 0, width, height, 0x24000000\)/u);
  assert.doesNotMatch(source, /shieldX|searchX \+ 5, searchY \+ 5/u);
});
