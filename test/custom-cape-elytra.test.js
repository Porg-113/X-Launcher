const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('custom capes only replace the Elytra texture when the switch is enabled', () => {
  assert.match(source, /useAsElytra \? customElytraTexture : originalElytraTexture/);
  assert.match(source, /playerSkinElytraComponent\(sourceSkin\)/);
  assert.match(source, /createTiledElytraImage/);
  assert.match(source, /1 \+ \(x % 10\)/);
  assert.match(source, /1 \+ \(y % 16\)/);
  assert.match(source, /\(color >>> 24\) == 0\) color = 0xFF000000/);
  assert.match(source, /isVanillaElytraPixel\(x, y\)/);
  assert.match(source, /y >= 19 && y <= 20/);
});

test('custom capes remain local', () => {
  const mainSource = require('./read-split-source')(path.join(__dirname, '..', 'src', 'main.js'));
  assert.doesNotMatch(mainSource, /syncCustomCapeOnline|\/v1\/me\/cape/);
  assert.doesNotMatch(source, /RemoteCosmetics\.cape\(/);
});

test('disabled custom Cape Elytra bypasses Minecraft cape fallback', () => {
  assert.match(source, /shouldForceVanillaElytra/);
  assert.match(source, /@Mixin\(WingsLayer\.class\)/);
  assert.match(source, /callback\.setReturnValue\(null\)/);
  assert.match(source, /'XLauncherWingsLayerMixin'/);
});
