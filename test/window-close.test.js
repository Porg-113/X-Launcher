'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const projectRoot = path.join(__dirname, '..');
const mainSource = readSplitSource(path.join(projectRoot, 'src', 'main.js'));
const rendererSource = readSplitSource(path.join(projectRoot, 'app.js'));
const launcherHtml = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');

test('the main window chrome includes a close button after the other controls', () => {
  assert.doesNotMatch(launcherHtml, /id="login-screen-close-btn"/);
  assert.match(launcherHtml, /id="window-minimize-btn"/);
  assert.match(launcherHtml, /id="window-maximize-btn"/);
  assert.match(launcherHtml, /id="window-maximize-btn"[\s\S]*?id="window-close-btn"/);
  assert.match(launcherHtml, /id="window-close-btn" class="window-btn window-btn-close"/);
  assert.doesNotMatch(rendererSource, /login-screen-close-btn/);
  assert.match(rendererSource, /getElementById\('window-close-btn'\)[\s\S]*?addEventListener\('click', \(\) => this\.closeWindow\(\)\)/);
  assert.match(rendererSource, /async closeWindow\(\)\s*\{[\s\S]*?window\.electronAPI\.windowClose\(\)/);
  const closeHandler = mainSource.match(/registerIpcHandler\('window-close',[\s\S]*?\n\}\);/);
  assert.ok(closeHandler, 'window-close IPC handler should be registered');
  assert.match(closeHandler[0], /targetWindow\.close\(\);[\s\S]*app\.quit\(\);/);
});