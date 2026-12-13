'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const rendererSource = readSplitSource(path.join(__dirname, '..', 'app.js'));

test('a second Minecraft launch resets progress before rendering the button', () => {
  const launchState = rendererSource.slice(
    rendererSource.indexOf('setMinecraftLaunchState(nextState)'),
    rendererSource.indexOf('updateMinecraftLaunchProgress(progress')
  );
  const resetIndex = launchState.indexOf('this.minecraftLaunchProgress = 0;');
  const buttonIndex = launchState.indexOf("document.getElementById('launch-btn')");

  assert.ok(resetIndex >= 0);
  assert.ok(buttonIndex > resetIndex);
  assert.match(launchState, /normalizedState === 'launching' && previousState !== 'launching'/u);
});

test('Minecraft progress renders synchronously without waiting for an animation frame', () => {
  const progressRenderer = rendererSource.slice(
    rendererSource.indexOf('animateMinecraftProgress(targetProgress'),
    rendererSource.indexOf('\n  cancelMinecraftProgressAnimation() {')
  );

  assert.match(progressRenderer, /this\.minecraftLaunchProgress = target;/u);
  assert.match(progressRenderer, /percent\.textContent = text/u);
  assert.doesNotMatch(progressRenderer, /requestAnimationFrame/u);
});

test('late progress events cannot restore a closed launch percentage', () => {
  const progressHandler = rendererSource.slice(
    rendererSource.indexOf('updateMinecraftLaunchProgress(progress'),
    rendererSource.indexOf('animateMinecraftProgress(targetProgress')
  );
  assert.match(progressHandler, /if \(this\.minecraftLaunchState !== 'launching'\) return;/u);
});
