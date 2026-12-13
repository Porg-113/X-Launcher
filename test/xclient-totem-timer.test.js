const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('Totem Holder and its HUD implementation are removed', () => {
  assert.doesNotMatch(source, /new Module\("totem"|moduleEnabled\("totem"\)|drawTotemIndicator|hasTotemInOffhand|getField\("TOTEM_OF_UNDYING"\)/u);
});

test('Timer editor hitbox matches its bare visible text instead of generic card padding', () => {
  assert.match(source, /if \("uptimer"\.equals\(id\)\) return new int\[\] \{ Math\.max\(1, textWidth\(font, "00:00:00"\)\), 9 \}/u);
});

test('the same shared features feed both supported version builds', () => {
  assert.match(source, /if \(minecraftVersion !== '26\.3'\) return sources/u);
  assert.match(source, /if \(!\['26\.2', '26\.3'\]\.includes\(version\)\)/u);
  assert.match(source, /\.\.\.commonSources,[\s\S]*?\.\.\.officialSources/u);
});
