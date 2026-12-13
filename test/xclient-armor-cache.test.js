'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.parts', 'part-03.jsfrag'),
  'utf8'
);

test('armor equipment results are cached before the fast-path return', () => {
  const armorItemsMethod = source.match(
    /private static Object\[\] armorItems\(Object player\) \{[\s\S]*?\r?\n  \}\r?\n\r?\n  private static boolean cachedTargetInReach\(/
  );

  assert.ok(armorItemsMethod, 'armorItems method should exist');
  assert.match(
    armorItemsMethod[0],
    /if \(hasAnyStack\(result\)\) \{\s*cachedArmorItems = result;\s*return cachedArmorItems;\s*\}/
  );
});
