'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const projectRoot = path.join(__dirname, '..');
const mainSource = readSplitSource(path.join(projectRoot, 'src', 'main.js'));
const rendererSource = readSplitSource(path.join(projectRoot, 'app.js'));
const modsEngineSource = fs.readFileSync(path.join(projectRoot, 'src', 'core', 'mods-engine.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
const preloadSource = fs.readFileSync(path.join(projectRoot, 'src', 'preload.js'), 'utf8');

test('startup hides the loader and applies the saved accent before renderer initialization', () => {
  assert.match(indexHtml, /<body>\s*<div class="window-drag-region"/);
  assert.match(indexHtml, /id="login-screen" class="screen"/);
  assert.match(indexHtml, /id="loading-overlay" class="loading-overlay hidden"[^>]*aria-hidden="true"/);
  assert.match(indexHtml, /window\.electronAPI\?\.startupPrimaryColor/);
  assert.match(preloadSource, /startupPrimaryColor:/);
  assert.match(mainSource, /additionalArguments: \[[\s\S]*startupTheme\.configured[\s\S]*x-client-primary-color/);
  assert.match(mainSource, /ensureStartupManagedModsCheck\(\{ silent: true \}\)/);
});

test('Microsoft login uses one isolated foreground window and one auth flow', () => {
  assert.match(mainSource, /if \(activeMicrosoftLoginRequest\)[\s\S]*return activeMicrosoftLoginRequest/);
  assert.match(mainSource, /if \(activeMicrosoftAuthFlow\)[\s\S]*return activeMicrosoftAuthFlow/);
  assert.match(mainSource, /session\.fromPartition\(partition, \{ cache: false \}\)/);
  assert.match(mainSource, /clearStorageData\(\)/);
  assert.match(mainSource, /contextIsolation: true[\s\S]*nodeIntegration: false[\s\S]*sandbox: true/);
  const loginWindowSource = mainSource.slice(
    mainSource.indexOf('async function openMicrosoftLoginWindow'),
    mainSource.indexOf('function closeMicrosoftLoginWindow')
  );
  assert.match(loginWindowSource, /backgroundColor: '#111318'/);
  assert.match(loginWindowSource, /icon: launcherIconPath/);
  assert.doesNotMatch(loginWindowSource, /alwaysOnTop|setAlwaysOnTop|frame:\s*false/);
  assert.doesNotMatch(loginWindowSource, /setPermissionRequestHandler/);
  assert.match(loginWindowSource, /on\('will-redirect', handleOAuthRedirect\)/);
  assert.match(loginWindowSource, /on\('will-navigate', handleOAuthRedirect\)/);
  assert.match(rendererSource, /if \(this\.microsoftLoginPromise\)/);
  assert.match(rendererSource, /if \(this\.microsoftLoginIpcActive\) \{\s*window\.electronAPI\.login\(\{ restartIfWindowClosed: true \}\)/);
  assert.match(rendererSource, /passThrough: true/);
  assert.match(rendererSource, /classList\.toggle\('is-nonblocking', Boolean\(options\.passThrough\)\)/);
  assert.doesNotMatch(mainSource, /await shell\.openExternal\(normalizedUrl\)/);
});

test('logout removes the current saved account and its Microsoft cache', () => {
  assert.match(mainSource, /return removeAccount\(currentAccountId, \{ activateNext: false \}\)/);
  assert.match(mainSource, /clearMicrosoftAuthCache\(removed\.user\?\.authCacheId\)/);
  assert.match(mainSource, /state\.accounts = state\.accounts\.filter\(\(entry\) => entry\.id !== normalizedAccountId\)/);
  const restoreBlock = mainSource.slice(
    mainSource.indexOf('function readSavedUserFile()'),
    mainSource.indexOf('function writeSavedUserFile(')
  );
  assert.doesNotMatch(restoreBlock, /sort\(\(left, right\).*updatedAt/);
});

test('startup restores the active saved account and refreshes Microsoft tokens without another login window', () => {
  const readSavedUserBlock = mainSource.slice(
    mainSource.indexOf('async function readSavedUser()'),
    mainSource.indexOf('function parseBooleanEnv(')
  );
  assert.match(readSavedUserBlock, /const savedUser = readSavedUserFile\(\)/);
  assert.doesNotMatch(readSavedUserBlock, /if \(!fs\.existsSync\(USER_FILE\)\)/);

  const refreshBlock = mainSource.slice(
    mainSource.indexOf('async function refreshOfficialMinecraftSession'),
    mainSource.indexOf('async function fetchMinecraftProfile(accessToken)')
  );
  assert.match(refreshBlock, /new Authflow\(/);
  assert.match(refreshBlock, /authCacheId,[\s\S]*AUTH_CACHE_DIR/);
  assert.match(refreshBlock, /getMinecraftJavaToken\(/);
  assert.doesNotMatch(refreshBlock, /loginWithOfficialMicrosoftXboxLogin/);
});

test('startup loads only dashboard essentials before lazy section loading', () => {
  const startupBlock = rendererSource.slice(
    rendererSource.indexOf('async loadGameData()'),
    rendererSource.indexOf('async loadGameDataForCurrentPerformanceMode()')
  );
  assert.match(startupBlock, /this\.ensureSectionDataLoaded\('packs'\)/);
  assert.match(startupBlock, /ensureSectionDataLoaded\('mods'\)/);
  assert.match(startupBlock, /ensureSectionDataLoaded\('modrinth'\)/);
  assert.match(rendererSource, /async loadSkinview3d\(\)/);
  assert.match(rendererSource, /this\.gameDataLoadPromise = loadPromise/);
  const splashLoader = rendererSource.slice(
    rendererSource.indexOf('async loadStartupDataBeforeSplashCloses()'),
    rendererSource.indexOf('async loadGameData()')
  );
  assert.doesNotMatch(splashLoader, /await this\.loadGameDataForCurrentPerformanceMode\(\)|ensureSectionDataLoaded\('skins'\)/);
  assert.match(modsEngineSource, /INSTALLED_MODS_CACHE_TTL_MS = 5 \* 60 \* 1000/);
  assert.match(mainSource, /const entry = rawEntry/);
});
