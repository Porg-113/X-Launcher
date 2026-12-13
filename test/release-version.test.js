'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { assertReleaseVersion } = require('../scripts/release-version');

test('release versions reject whitespace before artifact paths or Rust versions diverge', () => {
  for (const version of ['1.5.4 ', ' 1.5.4', '1.5.4\n', '1.5.4\t', '', undefined, 'v1.5.4', '1.5']) {
    assert.throws(() => assertReleaseVersion(version), /package.json.*ohne Leerzeichen/u);
  }
  assert.equal(assertReleaseVersion('1.5.4'), '1.5.4');
  assert.equal(assertReleaseVersion('1.10.12'), '1.10.12');
});
