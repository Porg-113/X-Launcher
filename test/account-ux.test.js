'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const projectRoot = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
const rendererSource = readSplitSource(path.join(projectRoot, 'app.js'));
const mainSource = readSplitSource(path.join(projectRoot, 'src', 'main.js'));
const styles = [
  fs.readFileSync(path.join(projectRoot, 'styles.css'), 'utf8'),
  fs.readFileSync(path.join(projectRoot, 'modern-launcher.css'), 'utf8')
].join('\n');

test('login screen reuses a saved account and hides offline login', () => {
  assert.match(html, /id="login-primary-label">Sign in with Xbox</);
  assert.match(rendererSource, /label\.textContent = 'Use this account'/);
  assert.match(rendererSource, /await this\.useSavedAccountFromLogin\(savedAccount\)/);
  assert.match(rendererSource, /offlineButton\?\.classList\.add\('hidden'\)/);
  assert.match(rendererSource, /await this\.loadAccounts\(\{ render: false \}\);\s*this\.showLoginScreen\(\)/);
});

test('login page hides its scrollbars and omits Microsoft guidance text', () => {
  assert.doesNotMatch(html, /Sign in on the official Xbox\/Microsoft website|Your browser will open automatically|launcher will continue after a successful sign-in/i);
  assert.match(styles, /#login-screen\s*\{[^}]*scrollbar-width:\s*none/s);
  assert.match(styles, /#login-screen::\-webkit-scrollbar,[\s\S]*?#login-screen \.login-box::\-webkit-scrollbar\s*\{\s*display:\s*none/s);
});

test('login screen hides the global window controls', () => {
  assert.match(html, /<body>\s*<div class="window-drag-region"/);
  assert.match(html, /id="login-screen" class="screen"/);
  assert.match(html, /id="loading-overlay" class="loading-overlay hidden"/);
  assert.doesNotMatch(html, /id="login-screen-close-btn"/);
  assert.match(html, /id="window-close-btn"/);
  assert.match(styles, /body\.login-screen-active \.global-window-controls\s*\{\s*display:\s*none/);
  assert.doesNotMatch(rendererSource, /login-screen-close-btn/);
  assert.doesNotMatch(styles, /login-screen-close-btn/);
  assert.match(styles, /\.btn-primary:hover\s*\{/);
  assert.match(styles, /\.btn-primary:active:not\(\:disabled\)\s*\{/);
  assert.match(rendererSource, /showLoginScreen\(\)\s*\{[\s\S]*?document\.body\.classList\.add\('login-screen-active'\)/);
  assert.match(rendererSource, /showMainScreen\([^)]*\)\s*\{\s*document\.body\.classList\.remove\('login-screen-active'\)/);
});

test('startup opens without a splash or forced display delay', () => {
  const initBlock = rendererSource.slice(
    rendererSource.indexOf('async init()'),
    rendererSource.indexOf('completeStartupUiInitialization()')
  );
  const loadUserBlock = rendererSource.slice(
    rendererSource.indexOf('async loadUserInfo()'),
    rendererSource.indexOf('async loadGameData()')
  );
  assert.doesNotMatch(initBlock, /showLoading|setTimeout/);
  assert.match(html, /id="loading-overlay" class="loading-overlay hidden"[^>]*aria-hidden="true"/);
  assert.doesNotMatch(loadUserBlock, /showLoading/);
  assert.doesNotMatch(loadUserBlock, /else\s*\{[\s\S]*?showLoading\(/);
  assert.doesNotMatch(rendererSource, /loading-close-btn/);
  assert.doesNotMatch(rendererSource, /15000\s*-\s*elapsedMs/);
});

test('Play Offline opens a name dialog and creates the selected offline account', () => {
  assert.match(html, /id="offline-account-modal"[\s\S]*id="offline-login-name-input"[\s\S]*Offline-Account erstellen/);
  assert.match(rendererSource, /async handleOfflineLogin\(\)\s*\{\s*this\.showMainScreen\(\);[\s\S]*modal\?\.classList\.remove\('hidden'\)/);
  assert.match(rendererSource, /async confirmOfflineAccount\(\)[\s\S]*await this\.addOfflineAccount\(username\)/);
  assert.match(rendererSource, /async addOfflineAccount\(usernameOverride = ''\)[\s\S]*window\.electronAPI\.loginOffline\(username\)/);
});

test('Microsoft login starts fresh and cancels the in-flight request when its window closes', () => {
  assert.match(mainSource, /createMicrosoftAuthorizationRequest\(Titles\.MinecraftJava\)/);
  assert.match(mainSource, /parseMicrosoftAuthorizationRedirect\(redirectUrl, microsoftLoginOAuthState\)/);
  assert.match(mainSource, /loginWindow\.on\('close',[\s\S]*?cancelMicrosoftLoginWorker\?\.\(createMicrosoftLoginCancelledError\(\)\)/);
  assert.match(mainSource, /new Worker\(path\.join\(__dirname, 'microsoft-login-worker\.js'\)/);
  assert.doesNotMatch(mainSource, /microsoftLoginUrl/);
  const deviceCodeFlow = mainSource.slice(
    mainSource.indexOf('async function performOfficialMicrosoftXboxLogin'),
    mainSource.indexOf('function startMicrosoftLoginWorker')
  );
  assert.doesNotMatch(deviceCodeFlow, /device_code|verification_uri|user_code/);
  assert.doesNotMatch(mainSource, /loginWindow\.on\('close',[\s\S]*?event\.preventDefault\(\)/);
  assert.match(mainSource, /icon: launcherIconPath/);
  assert.match(mainSource, /select-webauthn-account[\s\S]*dialog\.showMessageBox/);
  assert.doesNotMatch(mainSource, /Microsoft-Passkey auswählen|Passkey \$\{index \+ 1\}/);
});

test('saved account cards receive their matching email and no active left stripe', () => {
  assert.match(mainSource, /email: String\(rawUser\?\.email \|\| rawAccount\?\.email \|\| ''\)\.trim\(\)/);
  assert.match(mainSource, /readOfficialLauncherAccountEmail\(account\.uuid\)/);
  assert.match(rendererSource, /class="account-email"[^>]*>\$\{this\.escapeHtml\(email\)\}/);
  assert.match(rendererSource, /class="btn btn-primary account-icon-button"[^>]*aria-label="\$\{active \? 'Current account' : 'Use account'\}"/);
  assert.match(rendererSource, /class="btn btn-secondary account-icon-button"[^>]*aria-label="Remove account"/);
  assert.doesNotMatch(rendererSource, /<span>Use<\/span>|<span>Remove<\/span>/);
  assert.doesNotMatch(styles, /\.account-switch-card\.active\s*\{[^}]*inset 3px 0 0/s);
});

test('removing the active account selects the newest remaining account', () => {
  const removeAccount = mainSource.slice(
    mainSource.indexOf('function removeAccount(accountId)'),
    mainSource.indexOf('function createOfflineAccount(username)')
  );
  assert.match(removeAccount, /state\.accounts[\s\S]*\.sort\(\(left, right\) => getVersionTimestamp\(right\.updatedAt\) - getVersionTimestamp\(left\.updatedAt\)\)\[0\]/);
  assert.match(removeAccount, /writeSavedUserFile\(nextActiveAccount\.user, 'remove-account-activate-next'\)/);
});

test('missing current session is restored from the saved account state', () => {
  const readSavedUserFile = mainSource.slice(
    mainSource.indexOf('function readSavedUserFile()'),
    mainSource.indexOf('function writeSavedUserFile(')
  );
  assert.match(readSavedUserFile, /const accountsState = readAccountsState\(\)/);
  assert.match(readSavedUserFile, /accountsState\.accounts\.find\(\(account\) => account\.id === accountsState\.activeAccountId\)/);
  assert.match(readSavedUserFile, /reason: 'restore-from-account-state'/);
});

test('responsive buttons keep their labels centered', () => {
  assert.match(styles, /\.btn,\s*\.username-button,\s*\.btn-logout\s*\{[^}]*display: inline-flex[^}]*justify-content: center[^}]*text-align: center/s);
  assert.match(styles, /@media \(max-width: 1100px\)[\s\S]*\.accounts-layout\s*\{\s*grid-template-columns: minmax\(0, 1fr\)/);
});
