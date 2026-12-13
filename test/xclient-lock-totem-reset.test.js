'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('Lock is a keybind module and blocks container actions before they run', () => {
  assert.match(source, /new Module\("lock", "Lock"[\s\S]*?false, true\)/u);
  assert.match(source, /@Inject\(method = "clicked", at = @At\("HEAD"\), cancellable = true/u);
  assert.match(source, /xclient\$blockLockedInventoryAction[\s\S]*LockManager\.cancelClick/u);
  assert.match(source, /actionName\.contains\("QUICK_MOVE"\)/u);
  assert.match(source, /actionName\.contains\("SWAP"\)/u);
  assert.match(source, /actionName\.contains\("PICKUP_ALL"\)/u);
  assert.match(source, /fingerprint\(stack\)/u);
  assert.match(source, /LockManager\.toggleAll\(Minecraft\.getInstance\(\)\)/u);
  assert.match(source, /LockManager\.lockAllEnabled\(\) \? "Unlock All" : "Lock All"/u);
  assert.match(source, /'XClientSlotLockIconMixin'/u);
  assert.match(source, /LockManager\.drawLockIcon\(graphics, this, slot\)/u);
  assert.match(source, /stack != locked\.getValue\(\)\.stack\(\)/u);
  assert.match(source, /LockManager\.toggleHovered\(client\)/u);
  assert.doesNotMatch(source, /module\.enabled\) LockManager\.toggleHovered/u);
  assert.match(source, /lockInventory\(inventory\)/u);
  assert.doesNotMatch(source, /static synchronized void tick\(Object client\) \{\s*if \(lockAll\) \{\s*syncAll/u);
});

test('Totem Counter counts stack amounts and has a resolution-aware centered default', () => {
  assert.match(source, /new Module\("totemcounter", "Totem Counter"/u);
  assert.match(source, /moduleEnabled\("totemcounter"\)/u);
  assert.match(source, /item\.contains\("totem_of_undying"\)/u);
  assert.match(source, /total \+= Math\.max\(0, number\.intValue\(\)\)/u);
  assert.match(source, /"totemcounter"\.equals\(id\) && !customPosition\[index\]/u);
  assert.match(source, /getGuiScaledWidth|getGuiScaledHeight/u);
  assert.match(source, /"totemcounter"/u);
});

test('the editor limits previews, clicks and collisions to overlays with a registered module', () => {
  const overlayIds = source.match(/private static final String\[\] IDS = \{([^}]+)\}/u)[1].match(/"[^"]+"/gu).map(id => id.slice(1, -1));
  const moduleIds = new Set([...source.matchAll(/new Module\("([^"]+)"/gu)].map(match => match[1]));
  assert.deepEqual(overlayIds.filter(id => moduleIds.has(id)), [
    'fps', 'coords', 'nethercoords', 'keys', 'cps', 'clock', 'armor', 'sounddisplay', 'uptimer', 'effects', 'totemcounter'
  ]);
  assert.match(source, /static String\[\] editorIds\(\)[\s\S]*?MenuModules\.standardModules\(\)[\s\S]*?module\.id\.equals\(id\)/u);
  assert.equal([...source.matchAll(/for \(String id : OverlaySettings\.editorIds\(\)\)/gu)].length, 3, 'renderers and menu exclusion layout use module-backed overlays');
  assert.equal([...source.matchAll(/String\[\] ids = OverlaySettings\.editorIds\(\)/gu)].length, 4, 'click and collision checks use the same overlays');
  assert.doesNotMatch(source, /overlayResetButtonBounds|OverlaySettings\.reset\(selectedOverlay\)/u);
});
