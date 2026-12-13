'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const readSplitSource = require('./read-split-source');

const projectRoot = path.resolve(__dirname, '..');
const mainSource = readSplitSource(path.join(projectRoot, 'src', 'main.js'));

test('Minecraft window title uses X Launcher and the active Minecraft version', () => {
  assert.match(
    mainSource,
    /function getLaunchProfileWindowTitle[\s\S]*?`X Launcher\$\{minecraftVersion \? ` \$\{minecraftVersion\}` : ''\}`/
  );
  assert.match(mainSource, /startMinecraftWindowTitleSync\(child\.pid, minecraftWindowTitle, launchLogPath\)/);
});
