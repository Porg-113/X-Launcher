const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('the former smallest Crosshair size is the middle of five size steps', () => {
  assert.match(source, /MIN_SCALE = 1/);
  assert.match(source, /MAX_SCALE = 5/);
  assert.match(source, /DEFAULT_SCALE = 3/);
  assert.match(source, /savedScale \+ 2/);
  assert.match(source, /case 1 -> "1\/3x"/);
  assert.match(source, /case 2 -> "2\/3x"/);
  assert.match(source, /case 4 -> "2x"/);
  assert.match(source, /case 5 -> "3x"/);
});

test('the Crosshair editor uses an English two-column layout with a centered slider', () => {
  assert.doesNotMatch(source, /"Groesse"/);
  assert.doesNotMatch(source, /"Alert"/);
  assert.match(source, /"Attack Color"/);
  assert.match(source, /gridX = contentX \+ contentW - gridSize/);
  assert.match(source, /int trackY = y \+ 5/);
  assert.match(source, /x \+ safeFilled, y \+ 5/);
  assert.doesNotMatch(source, /graphics(?:\.method_25300)?\([^\n]*CrosshairSettings\.scaleLabel\(\)/);
});
