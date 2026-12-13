'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseResourcePackMetadata, isResourcePackFormatCompatible } = require('../src/core/resource-pack-metadata');

test('classifies modern, legacy and minor-version pack ranges for the actual game format', () => {
  const current = { major: 97, minor: 1 };
  const compatible = (pack) => isResourcePackFormatCompatible({ pack }, current);
  assert.equal(compatible({ pack_format: 15, supported_formats: [15, 255], min_format: 15, max_format: 255 }), true);
  assert.equal(compatible({ pack_format: 15, min_format: 15, max_format: 255 }), false);
  assert.equal(compatible({ pack_format: 15, supported_formats: [15, 128], min_format: 15, max_format: 255 }), false);
  assert.equal(compatible({ min_format: [97, 0], max_format: 97 }), true);
  assert.equal(compatible({ min_format: [97, 0], max_format: [97, 0] }), false);
  assert.equal(compatible({ min_format: [97, 2], max_format: 98 }), false);
  assert.equal(compatible({ pack_format: 34, supported_formats: { min_inclusive: 8, max_inclusive: 69 } }), false);
  assert.equal(isResourcePackFormatCompatible({ pack: { pack_format: 15, supported_formats: [15, 32] } }, { major: 22 }), true);
  assert.equal(isResourcePackFormatCompatible({ pack: { pack_format: 15, supported_formats: [15, 32] } }, { major: 9 }), false);
  assert.equal(isResourcePackFormatCompatible({ pack: {} }, null), null);
});

test('repairs Modrinth packs with only surplus closing braces after valid metadata', () => {
  const malformed = '{"pack":{"pack_format":15,"description":"Crystal Tweaks"},"overlays":{"entries":[]}}\n  }\n';
  const result = parseResourcePackMetadata(malformed);
  assert.equal(result.repaired, true);
  assert.equal(result.metadata.pack.pack_format, 15);
  assert.doesNotThrow(() => JSON.parse(result.normalizedText));
});

test('does not hide arbitrary or truncated metadata corruption', () => {
  assert.throws(() => parseResourcePackMetadata('{"pack":{"pack_format":15}'), /JSON/u);
  assert.throws(() => parseResourcePackMetadata('{"pack":{}} garbage'), /JSON/u);
});
