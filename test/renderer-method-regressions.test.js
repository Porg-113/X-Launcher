'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

test('renderer methods are not silently replaced by later fragment placeholders', () => {
  const source = readSplitSource(path.join(__dirname, '..', 'app.js'));
  const methods = [...source.matchAll(/^  (?:async )?([A-Za-z_$][\w$]*)\([^\n]*\) \{/gm)]
    .map((match) => match[1]);
  for (const name of ['handleModrinthTypeChange', 'renderModrinthResults',
    'isDashboardSkinAnimationsEnabled', 'renderSkinFrontPreviewCanvas']) {
    assert.equal(methods.filter((method) => method === name).length, 1, name);
  }
});
