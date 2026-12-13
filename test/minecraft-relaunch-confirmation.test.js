'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const root = path.join(__dirname, '..');
const rendererSource = readSplitSource(path.join(root, 'app.js'));
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('repeat launches have no confirmation while active Minecraft instances remain blocked', () => {
  const launchMethod = rendererSource.slice(rendererSource.indexOf('async launchMinecraft(options = {})'),
    rendererSource.indexOf('\n  playDashboardSkinLaunchExitAnimation()'));
  assert.doesNotMatch(launchMethod, /showConfirm|launchAgain/);
  assert.match(launchMethod, /if \(this\.minecraftLaunchState !== 'idle'\)/);
  assert.match(launchMethod, /window\.electronAPI\.launchMinecraft/);
});

test('shared confirmation dialogs retain their existing buttons', () => {
  assert.match(html, /id="confirm-cancel-btn" class="btn btn-secondary"/u);
  assert.match(html, /id="confirm-ok-btn" class="btn btn-danger"/u);
  assert.match(rendererSource, /\['Ja', 'Yes'\]/u);
  assert.match(rendererSource, /\['Nein', 'No'\]/u);
});

test('cape editor strings have German sources and English translations', () => {
  assert.doesNotMatch(rendererSource, /setCapeEditorError\('(Cape texture could not be loaded\.|Please enter a name for your cape\.)'\)/u);
  assert.match(rendererSource, /\['Cape-Textur konnte nicht geladen werden\.', 'Cape texture could not be loaded\.'\]/u);
  assert.match(rendererSource, /\['Bitte gib einen Namen für dein Cape ein\.', 'Please enter a name for your cape\.'\]/u);
  assert.match(rendererSource, /label: 'Hinten · von außen sichtbar'/u);
  assert.match(rendererSource, /label\.textContent = this\.localizeText\(face\.label\)/u);
});
