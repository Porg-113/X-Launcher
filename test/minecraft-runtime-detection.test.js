'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const root = path.join(__dirname, '..');
const mainSource = readSplitSource(path.join(root, 'src', 'main.js'));
const rendererSource = readSplitSource(path.join(root, 'app.js'));
const htmlSource = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('Minecraft runtime status verifies the tracked process and recognizes launcher argfiles', () => {
  assert.match(mainSource, /function isProcessIdActive\(processId\)/u);
  assert.match(mainSource, /process\.kill\(normalizedProcessId, 0\)/u);
  assert.match(mainSource, /if \(isProcessIdActive\(activeMinecraftProcess\.pid\)\) return true;/u);
  assert.match(mainSource, /activeMinecraftProcess = null;\s*minecraftLaunchReserved = false;/u);
  assert.match(mainSource, /net\\\\\.minecraft[\s\S]*-launch\\\\\.args[\s\S]*-Dxlauncher/u);
});

test('runtime polling can enter running and leave every stale busy state', () => {
  const lifecycle = rendererSource.slice(
    rendererSource.indexOf('setupMinecraftLifecycleSync()'),
    rendererSource.indexOf('\n  handleModOperationProgress(')
  );

  assert.match(lifecycle, /status\?\.running && this\.minecraftLaunchState !== 'running'/u);
  assert.match(lifecycle, /!status\?\.running && !status\?\.launching && this\.minecraftLaunchState !== 'idle'/u);
  assert.match(lifecycle, /if \(!document\.hidden\) \{\s*refreshRuntimeStatus\(\);/u);
  assert.match(lifecycle, /if \(this\.minecraftLaunchState !== 'idle'\) \{\s*refreshRuntimeStatus\(\);/u);
  assert.match(lifecycle, /\}, 2000\);/u);
});

test('unlocking Minecraft state immediately rerenders locked content controls', () => {
  const stateHandler = rendererSource.slice(
    rendererSource.indexOf('setMinecraftLaunchState(nextState)'),
    rendererSource.indexOf('\n  updateMinecraftLaunchProgress(')
  );

  assert.match(stateHandler, /previousState !== normalizedState && this\.loadedSections\?\.has\('mods'\)/u);
  assert.match(stateHandler, /this\.modsRenderSignature = '';\s*this\.renderMods\(\);/u);
});

test('a process spawn error broadcasts Minecraft closed to release the UI', () => {
  assert.match(
    mainSource,
    /child\.once\('error', \(error\) => \{[\s\S]*sendMinecraftLifecycleEvent\('minecraft-closed'/u
  );
});

test('launcher minimizes after Minecraft starts when the default-on setting is enabled', () => {
  assert.match(rendererSource, /xLauncherMinimizeOnMinecraftStart[\s\S]*readStoredBoolean\(this\.minimizeLauncherOnMinecraftStartStorageKey, true\)/u);
  assert.match(htmlSource, /id="minimize-launcher-on-minecraft-start" checked/u);
  assert.match(rendererSource, /handleMinimizeLauncherOnMinecraftStartChange[\s\S]*writeStoredBoolean\(this\.minimizeLauncherOnMinecraftStartStorageKey/u);
  assert.match(rendererSource, /if \(this\.minimizeLauncherOnMinecraftStartEnabled\) \{\s*await this\.minimizeWindow\(\);/u);
});
