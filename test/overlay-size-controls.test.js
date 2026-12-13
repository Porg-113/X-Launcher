const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('HUD modules expose bounded proportional scaling and editor resize handles', () => {
  assert.match(source, /MIN_SCALE = 0\.50F/);
  assert.match(source, /MAX_SCALE = 1\.20F/);
  assert.match(source, /DEFAULT_SCALE = 1\.00F/);
  assert.match(source, /float\[\] scale/);
  assert.match(source, /readFloat\(body, "scale", DEFAULT_SCALE\)/);
  assert.match(source, /String\.format\(java\.util\.Locale\.ROOT, "%.4f", scale\[index\]\)/);
  assert.match(source, /RESIZE_HANDLE_SIZE = 6/);
  assert.match(source, /HudOverlay\.editorScaledBounds/);
  assert.match(source, /requested = denominator <= 0\.0F/);
  assert.match(source, /OverlaySettings\.isOverlay\(module\.id\)/);
  assert.match(source, /drawScaleButton[^;]*"-"[^;]*OverlaySettings\.canShrink/);
  assert.match(source, /drawScaleButton[^;]*"\+"[^;]*OverlaySettings\.canGrow/);
  assert.match(source, /OverlaySettings\.resize\(module\.id, -1\)/);
  assert.match(source, /OverlaySettings\.resize\(module\.id, 1\)/);
});
