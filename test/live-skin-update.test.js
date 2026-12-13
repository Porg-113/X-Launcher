'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const projectRoot = path.join(__dirname, '..');
const mainSource = readSplitSource(path.join(projectRoot, 'src', 'main.js'));
const rendererSource = readSplitSource(path.join(projectRoot, 'app.js'));
const modPartsDir = path.join(projectRoot, 'scripts', 'build-x-launcher-menu-mod.parts');
const modSource = fs.readdirSync(modPartsDir)
  .filter((name) => name.endsWith('.jsfrag'))
  .sort()
  .map((name) => fs.readFileSync(path.join(modPartsDir, name), 'utf8'))
  .join('');

test('skin interface labels have complete German and English translations', () => {
  assert.match(rendererSource, /\['Skin-Auswahl', 'Skin selection'\]/u);
  assert.match(rendererSource, /\['Skin auswählen und verwalten\.', 'Select and manage skins\.'\]/u);
  assert.match(rendererSource, /\['Aktueller Skin', 'Current skin'\]/u);
  assert.match(rendererSource, /\['Meine Skins', 'My skins'\]/u);
  assert.match(rendererSource, /\['Skin importieren', 'Import skin'\]/u);
  assert.match(rendererSource, /\['Aktivieren', 'Activate'\]/u);
});

test('skin changes are published to a live state file while Minecraft is running', () => {
  assert.match(mainSource, /LIVE_SKIN_STATE_FILE = path\.join\(CONFIG_DIR, 'x-client-live-skin\.json'\)/);
  assert.match(mainSource, /writeLiveSkinState\(skins, activeSkinId\)/);
  assert.match(mainSource, /isMinecraftProcessActive\(\)[\s\S]*scheduleLiveSkinAccountSync\(\)/);
  assert.match(mainSource, /-Dxlauncher\.skin\.live\.path=\$\{LIVE_SKIN_STATE_FILE\}/);
});

test('the client applies live skins in multiplayer and singleplayer and shows the rejoin notice', () => {
  assert.match(modSource, /LocalSkinOverride\.pollLauncherSkin\(client\)/);
  assert.match(modSource, /Files\.readAllBytes\(path\), model\)/);
  assert.match(modSource, /HudOverlay\.showSkinChangeToast\(name, sessionType == 1\)/);
  assert.match(modSource, /skinChangeToastServer \? "Reconnect" : "Skin changed"/);

  const skinToastHints = ['Reconnect', 'Skin changed'];
  assert.ok(skinToastHints.every((hint) => hint.length <= 15));
  assert.match(modSource, /identifier\("x-client", "x_client_logo"\)/);
  assert.match(modSource, /int x = screenW - width - 4/);
});
