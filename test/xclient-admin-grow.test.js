'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('admin tools live outside the standard menu behind the fixed comma key', () => {
  assert.match(source, /OWNER_ONLY_MODULES = Set\.of\([^\n]*"grow"/u);
  assert.match(source, /static Module\[\] standardModules\(\)[\s\S]*?return STANDARD_MODULES;/u);
  assert.match(source, /static Module\[\] adminModules\(\)[\s\S]*?OwnerAccess\.canOpenAdminMenu\(\) \? ADMIN_MODULES : new Module\[0\]/u);
  assert.match(source, /private static final int ADMIN_MENU_KEY = InputConstants\.KEY_COMMA;/u);
  assert.match(source, /event\.key\(\) == ADMIN_MENU_KEY[\s\S]*?!OwnerAccess\.canOpenAdminMenu\(\)/u);
  assert.match(source, /if \(!OwnerAccess\.canOpenAdminMenu\(\) \|\| !MenuModules\.isOwnerOnly\(id\)\) return;/u);
  assert.match(source, /static boolean canOpenAdminMenu\(\) \{[\s\S]*?hasPermission\(\) \|\| hasDelegatedPermission\("adminmenu"\)/u);
  assert.match(source, /hasDelegatedPermission\("adminmenu"\) \|\| hasDelegatedPermission\(target\)/u);
  assert.doesNotMatch(source, /new KeyMapping\([^\n]*ADMIN_MENU/u);
  const regularScreen = source.slice(
    source.indexOf("'dev/xlauncher/client/XLauncherMenuScreen.java'", source.indexOf('const officialSources')),
    source.indexOf('const intermediarySources')
  );
  assert.match(regularScreen, /MenuModules\.standardModules\(\)/u);
  assert.match(regularScreen, /adminEditorMode \? MenuModules\.adminModules\(\) : MenuModules\.standardModules\(\)/u);
  assert.match(regularScreen, /adminEditorMode && MenuModules\.isOwnerOnly\(adminModuleId\)/u);
  assert.match(source, /setMenuScreenSafely\(client, new XLauncherMenuScreen\(true\)\)/u);
});

test('Grow scans large amethyst buds and optionally outlines their chunks', () => {
  assert.match(source, /state\.is\(Blocks\.LARGE_AMETHYST_BUD\)/u);
  assert.doesNotMatch(source, /state\.is\(Blocks\.(?:SMALL|MEDIUM)_AMETHYST_BUD\)/u);
  assert.match(source, /largeAmethyst = Boolean\.parseBoolean/u);
  assert.match(source, /chunkOutline = Boolean\.parseBoolean/u);
  assert.match(source, /growType == GrowSettings\.LARGE_AMETHYST && GrowSettings\.chunkOutline\(\) && !chunkOutlineAdded/u);
  assert.match(source, /GrowSettings\.CHUNK_OUTLINE/u);
  assert.match(source, /SCAN_BUDGET_NANOS = 2_500_000L/u);
  assert.match(source, /MAX_CHUNKS_PER_FRAME = 8/u);
});

test('admin card bodies toggle and their three dots open the shared editor', () => {
  const adminScreen = source.slice(
    source.indexOf("'dev/xlauncher/client/XAdminMenuScreen.java'", source.indexOf('const officialSources')),
    source.indexOf("'dev/xlauncher/client/XLauncherMenuScreen.java'", source.indexOf('const officialSources'))
  );
  assert.doesNotMatch(adminScreen, /searchQuery|drawSearch|texture/iu);
  assert.match(adminScreen, /PANEL_MAX_WIDTH = 292/u);
  assert.match(adminScreen, /PANEL_MAX_HEIGHT = 148/u);
  assert.match(adminScreen, /drawModuleCard/u);
  assert.match(adminScreen, /module\.toggleable && !inside\(mouseX, mouseY, switchX/u);
  assert.match(adminScreen, /setAdminModuleEnabled\(module\.id, !module\.enabled\)/u);
  assert.match(adminScreen, /pendingEditorId = module\.id/u);
  assert.doesNotMatch(adminScreen, /X CLIENT ADMIN|"MODULES"|"SETTINGS"|KEY  ,/u);
  assert.match(adminScreen, /keyCode == InputConstants\.KEY_ESCAPE[\s\S]*?closeMenu\(\)/u);
  assert.match(source, /!module\.keyBindable \|\| MenuModules\.isOwnerOnly\(module\.id\)[\s\S]*?moduleKeys\[index\] = null/u);
  assert.match(source, /MenuModules\.isOwnerOnly\(module\.id\)[\s\S]*?setAdminModuleEnabled\(module\.id, !module\.enabled\)/u);
  assert.match(source, /private MenuModules\.Module\[\] editorModules\(\)/u);
  assert.match(source, /setSelectedModuleEnabled/u);
  assert.match(source, /setSelectedModuleKey/u);
  assert.match(source, /drawGrowEditor/u);
  assert.match(source, /handleGrowEditorClick/u);
  assert.match(source, /returnToAdminMenu\(this\)/u);
});

test('admin cards and editors stay in one shared screen without a transition callback', () => {
  const clientSource = source.slice(
    source.indexOf("'dev/xlauncher/client/XLauncherMenuClient.java'", source.indexOf('const officialSources')),
    source.indexOf("'dev/xlauncher/client/XClientTutorialScreen.java'", source.indexOf('const officialSources'))
  );
  assert.match(clientSource, /toggleAdminMenu\(Minecraft client\)[\s\S]*?new XLauncherMenuScreen\(true\)/u);
  assert.doesNotMatch(clientSource, /openAdminModuleEditor/u);
  assert.match(clientSource, /private static void setMenuScreenSafely[\s\S]*?client\.gui\.setScreen\(screen\)/u);
  assert.doesNotMatch(clientSource, /client\.setScreenAndShow\(/u);
});

test('every requested admin module is routed through the shared editor', () => {
  for (const id of ['mobtrack', 'atribute', 'grow', 'xray', 'autohit']) {
    assert.match(source, new RegExp(`new Module\\("${id}"`, 'u'));
  }
  assert.match(source, /for \(int index = 0; index < modules\.length; index\+\+\)[\s\S]*?pendingEditorId = module\.id/u);
  assert.match(source, /int index = hitModule\(event\.x\(\), event\.y\(\)\)[\s\S]*?selectedIndex = index/u);
  assert.match(source, /private void returnToAdminMenu\(\)[\s\S]*?if \(adminEditorMode\) \{[\s\S]*?selectedIndex = -1/u);
});

test('the shared editor renders each module description only once', () => {
  const regularScreen = source.slice(
    source.indexOf("'dev/xlauncher/client/XLauncherMenuScreen.java'", source.indexOf('const officialSources')),
    source.indexOf('const intermediarySources')
  );
  const detailRenderer = regularScreen.slice(
    regularScreen.indexOf('private void drawDetail('),
    regularScreen.indexOf('private void drawEditorBadge(')
  );
  assert.equal((detailRenderer.match(/module\.description/g) || []).length, 1);
  assert.doesNotMatch(detailRenderer, /drawGenericEditor/u);
  assert.doesNotMatch(regularScreen, /drawButton\([^\n]*"BACK"/u);
  assert.match(regularScreen, /if \(!hasSettingsEditor\(module\) && !"fakename"\.equals\(module\.id\)\) \{\s*drawDescription\(graphics, font, module\.description/u);
  assert.match(regularScreen, /font\.width\(next\) > maxWidth/u);
  assert.doesNotMatch(regularScreen, /shortDescription|substring\(0, 27\) \+ "\.\.\."/u);
  assert.match(regularScreen, /adminEditorMode && selectedIndex < 0 \? 160 : PANEL_MAX_HEIGHT/u);
});
