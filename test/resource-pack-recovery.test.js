'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { restoreSelectedResourcePacks } = require('../src/core/resource-pack-recovery');

test('launch recovery restores only selected missing packs and leaves priority untouched', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'resource-pack-recovery-'));
  const gameDir = path.join(root, 'active');
  const targetDir = path.join(gameDir, 'resourcepacks');
  const fallbackDir = path.join(root, 'standard', 'resourcepacks');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(fallbackDir, { recursive: true });
  const selection = ['vanilla', 'file/Legacy Console.zip', 'file/Chosen.zip'];
  fs.writeFileSync(path.join(gameDir, 'options.txt'), `resourcePacks:${JSON.stringify(selection)}\n`);
  fs.writeFileSync(path.join(fallbackDir, 'Legacy Console.zip'), 'legacy pack');
  fs.writeFileSync(path.join(fallbackDir, 'Chosen.zip'), 'chosen pack');
  fs.writeFileSync(path.join(fallbackDir, 'Not Selected.zip'), 'unselected pack');

  const result = await restoreSelectedResourcePacks({
    gameDir,
    resourcepacksDir: targetDir,
    fallbackDirs: [fallbackDir],
    validatePack: (filePath) => assert.ok(fs.statSync(filePath).size > 0)
  });

  assert.deepEqual(result.restored, ['Legacy Console.zip', 'Chosen.zip']);
  assert.deepEqual(fs.readdirSync(targetDir).sort(), ['Chosen.zip', 'Legacy Console.zip']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(gameDir, 'options.txt'), 'utf8').match(/^resourcePacks:(.*)$/mu)[1]), selection);
});
