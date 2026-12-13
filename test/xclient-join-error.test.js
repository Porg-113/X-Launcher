const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('join failures preserve Minecraft errors without an XClient replacement screen', () => {
  assert.doesNotMatch(source, /XClientJoinErrorScreen|XLauncherPlayDisconnectMixin|Connection interrupted|Ready to reconnect\./);
  const loginMixin = source.match(/'dev\/xlauncher\/client\/mixin\/XLauncherLoginDisconnectMixin.java': String.raw`([\s\S]*?)`,/)[1];
  assert.match(loginMixin, /@Inject\(method = "onDisconnect", at = @At\("HEAD"\), require = 1\)/);
  assert.match(loginMixin, /ReconnectController\.handleLoginFailure/);
  assert.doesNotMatch(loginMixin, /callback\.cancel|cancellable = true|setScreen|startConnecting/);
});

test('original armor ItemStack rendering remains enabled', () => {
  const armorMethod = source.match(
    /private static void drawArmorStatus[\s\S]*?\n  private static void drawArmorSlot/
  );
  assert.ok(armorMethod);
  assert.match(armorMethod[0], /drawItemStack\(graphics, stack, itemX, itemY, icon\)/);
  assert.match(armorMethod[0], /OverlaySettings\.restColor\("armor"\)/);
});

test('More Chunks is removed and configurable block outlines are built in', () => {
  const modules = source.match(/static final Module\[] MODULES = \{[\s\S]*?\n  \};/);
  assert.ok(modules);
  assert.doesNotMatch(modules[0], /morechunks|More Chunks/i);
  assert.match(modules[0], /new Module\("blockoutline", "Block Outline"/);
  assert.match(source, /@Mixin\(LevelRenderer\.class\)[\s\S]*method = "submitBlockOutline"/);
  assert.match(source, /BlockOutlineSettings\.MIN_THICKNESS/);
  assert.match(source, /MenuModules\.isOwnerOnly\(module\.id\)/);
});

test('menu and overlay colors use their selected values without accent mixing', () => {
  assert.match(source, /static int secondArgb\(int alpha\)/);
  assert.doesNotMatch(source, /searchFocused \? LauncherTheme\.accentArgb\(230\)[^\n]*LauncherTheme\.secondArgb/);
  assert.match(source, /rawArgb\(OverlaySettings\.opacity\(id\), OverlaySettings\.restColor\(id\)\)/);
  assert.doesNotMatch(source, /accentValue = mix\(accentValue, second/);
  assert.doesNotMatch(source, /return value == 0x000000 \? value : secondColor\(\);/);
  assert.match(source, /int trackX = x \+ 62, trackY = y \+ 37/);
  assert.match(source, /int background = hovered \? LauncherTheme\.hoverArgb\(210\) : LauncherTheme\.secondArgb\(205\)/);
  assert.match(source, /roundedFill\(graphics, x, y, w, 22, LauncherTheme\.secondArgb\(58\)\)/);
});

test('owner-only Atribute attacks one tick after a hotbar slot change without a local miss delay', () => {
  assert.match(source, /OWNER_ONLY_MODULES = Set\.of\([^\n]*"atribute"/);
  assert.match(source, /new Module\("atribute", "Atribute"/);
  assert.match(source, /class HotbarAttributeController/);
  assert.match(source, /if \(slot != previousSlot\)[\s\S]*pendingTicks = 1;[\s\S]*pendingTicks--;[\s\S]*invokeAttack\(client\);/);
  assert.match(source, /setIntField\(client, 0, "missTime", "attackCooldown", "field_1771"\)/);
  assert.match(source, /HotbarAttributeController\.update\(client, moduleEnabled\("atribute"\) && isGameplayFocused\(client\)\)/);
});

test('Totem Holder is no longer part of the client', () => {
  assert.doesNotMatch(source, /OWNER_ONLY_MODULES = Set\.of\([^\n]*"totem"/);
  assert.doesNotMatch(source, /new Module\("totem", "Totem Holder"/);
});
