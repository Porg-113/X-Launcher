'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const root = path.join(__dirname, '..');
const rendererSource = readSplitSource(path.join(root, 'app.js'));
const mainSource = readSplitSource(path.join(root, 'src', 'main.js'));

test('expired Microsoft accounts open a fresh login instead of reusing stale credentials', () => {
  const savedAccountLogin = rendererSource.slice(
    rendererSource.indexOf('  async useSavedAccountFromLogin(account)'),
    rendererSource.indexOf('\n  getAnonymousStatsAccountKey()', rendererSource.indexOf('  async useSavedAccountFromLogin(account)'))
  );

  assert.match(savedAccountLogin, /result\.requiresLogin/u);
  assert.match(savedAccountLogin, /window\.electronAPI\.login\(\{ forceFresh: true \}\)/u);
  assert.match(mainSource, /loginOptions\.addAccount \|\| loginOptions\.forceFresh/u);
});

test('Microsoft session refresh is shared across concurrent callers', () => {
  const refresh = mainSource.slice(
    mainSource.indexOf('async function refreshOfficialMinecraftSession(savedUser'),
    mainSource.indexOf('\nasync function fetchMinecraftProfile(', mainSource.indexOf('async function refreshOfficialMinecraftSession(savedUser'))
  );

  assert.match(refresh, /if \(officialMinecraftSessionRefreshPromise\)/u);
  assert.match(refresh, /refreshOfficialMinecraftSessionOnce\(savedUser\)/u);
  assert.match(refresh, /officialMinecraftSessionRefreshPromise = null/u);
});

test('launch failures explicitly return to login when reauthentication is required', () => {
  const launchHandler = mainSource.slice(
    mainSource.indexOf("registerIpcHandler('launch-minecraft'"),
    mainSource.indexOf('\nasync function launchMinecraftOnce(', mainSource.indexOf("registerIpcHandler('launch-minecraft'"))
  );
  const rendererLaunch = rendererSource.slice(
    rendererSource.indexOf('  async launchMinecraft(options = {})'),
    rendererSource.indexOf('\n  playDashboardSkinLaunchExitAnimation()', rendererSource.indexOf('  async launchMinecraft(options = {})'))
  );

  assert.match(launchHandler, /requiresLogin: isMicrosoftReauthenticationRequired\(lastError\)/u);
  assert.match(rendererLaunch, /result\.requiresLogin/u);
  assert.match(rendererLaunch, /this\.showLoginScreen\(\)/u);
});
