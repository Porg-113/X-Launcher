const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.join(__dirname, '..');
const source = fs.readFileSync(
  path.join(projectRoot, 'scripts', 'build-x-launcher-menu-mod.parts', 'part-04.jsfrag'),
  'utf8'
);

test('X Client module activation consumes same-tick drop and offhand actions', () => {
  assert.match(source, /at = @At\("TAIL"\)[\s\S]*suppressDropAndOffhandForModuleKey\(event, action\)/u);
  assert.match(source, /releaseQueuedVanillaAction\(client\.options\.keyDrop, event\)/u);
  assert.match(source, /releaseQueuedVanillaAction\(client\.options\.keySwapOffhand, event\)/u);
  assert.match(source, /while \(mapping\.consumeClick\(\)\)/u);
  assert.match(source, /mapping == null \|\| !mapping\.matches\(event\)/u);
});
