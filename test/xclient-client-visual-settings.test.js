'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const partsDir = path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.parts');
const source = fs.readdirSync(partsDir)
  .filter((name) => name.endsWith('.jsfrag'))
  .sort()
  .map((name) => fs.readFileSync(path.join(partsDir, name), 'utf8'))
  .join('');

test('one client-only Time & Weather module exposes a time slider and three weather choices', () => {
  assert.match(source, /new Module\("timeweather", "Zeit & Wetter"/);
  assert.match(source, /drawClientWorldVisualEditor\(graphics, font, panelX, panelY, panelW\)/);
  assert.match(source, /draggingClientWorldTime/);
  assert.match(source, /String\[\] labels = \{ "Clear", "Rain", "Thunder" \}/);
  assert.match(source, /setClientWorldTimeTicks/);
  assert.match(source, /setClientWorldWeather/);
  assert.ok(source.includes('clientWorldTime\\": '));
  assert.ok(source.includes('clientWorldWeather\\": '));
});

test('world visual overrides only affect ClientLevel query results and never send server changes', () => {
  const mixinStart = source.indexOf('public abstract class XClientWorldVisualMixin');
  const mixinEnd = source.indexOf('public abstract class XClientSlotLockIconMixin', mixinStart);
  assert.notEqual(mixinStart, -1);
  assert.notEqual(mixinEnd, -1);
  const mixin = source.slice(mixinStart, mixinEnd);
  assert.match(mixin, /instanceof ClientLevel/);
  assert.match(mixin, /getOverworldClockTime/);
  assert.match(mixin, /getRainLevel/);
  assert.match(mixin, /getThunderLevel/);
  assert.doesNotMatch(mixin, /sendPacketToServer|ServerPlayNetworking|sendCommand/);
});

test('time overrides the ClientClockManager value used by world rendering', () => {
  const mixinStart = source.indexOf('@Mixin(targets = "net.minecraft.client.ClientClockManager$ClientClockInstance")');
  const mixinEnd = source.indexOf('public abstract class XClientSlotLockIconMixin', mixinStart);
  assert.notEqual(mixinStart, -1);
  assert.notEqual(mixinEnd, -1);
  const mixin = source.slice(mixinStart, mixinEnd);
  assert.match(mixin, /ClientClockManager\$ClientClockInstance/);
  assert.match(mixin, /@Inject\(method = "totalTicks"/);
  assert.match(mixin, /clientWorldTimeTicks\(\)/);
});

test('fullbright replaces the lightmap directly without adding or removing player effects', () => {
  const mixin = fs.readFileSync(path.join(__dirname, '../scripts/x-client-java/dev/xlauncher/client/mixin/XLauncherFullbrightMixin.java'), 'utf8');
  assert.match(mixin, /encoder\.clearColorTexture\(texture, new Vector4f\(1, 1, 1, 1\)\)/);
  assert.match(mixin, /else if \(xclient\$wasFullbright\)[\s\S]*?state\.needsUpdate = true/);
  assert.doesNotMatch(source + mixin, /applyNightVisionEffect|clearNightVisionEffect|createNightVisionInstance|NIGHT_VISION_EFFECT_AMPLIFIER/);
  assert.doesNotMatch(mixin, /addEffect|removeEffect|forceOptionNumber/);
});

test('the UI editor moves the existing vanilla effect-icon element without a duplicate overlay', () => {
  assert.match(source, /replaceVanillaStatusEffects\(identifierClass, hudElementClass, registryClass\);/);
  assert.match(source, /new String\[\] \{ "MOB_EFFECTS", "STATUS_EFFECTS", "POTION_ICONS" \}/);
  assert.match(source, /renderVanillaEffectIcons\(oldElement, method, args\);/);
  assert.match(source, /invokeHudElement\(oldElement, callbackMethod, args\);/);
  assert.match(source, /OverlaySettings\.x\("effects"\)/);
  assert.match(source, /OverlaySettings\.y\("effects"\)/);
  assert.match(source, /if \("effects"\.equals\(id\)\) return new int\[\] \{ 49, 24 \};/);
  assert.match(source, /int\[\] scaled = HudOverlay\.editorScaledBounds\(Minecraft\.getInstance\(\)\.font, id, text\);\s*return new int\[\] \{ x, y, scaled\[0\], scaled\[1\] \};/);
  assert.match(source, /drawGameEffectIcon\(graphics, "mob_effect\/speed", x, y\);/);
  assert.match(source, /drawGameEffectIcon\(graphics, "mob_effect\/strength", x \+ 25, y\);/);
  assert.doesNotMatch(source, /drawEffectStatus\s*\(/);
});
