'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareControlifyConfig } = require('../src/core/controlify-config');
const { synchronizeProfileSettings } = require('../src/core/profile-settings-sync');

function gameFixture(testContext) {
  const gameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'x-controlify-'));
  const active = path.join(gameDir, 'config', 'controlify');
  fs.mkdirSync(active, { recursive: true });
  testContext.after(() => fs.rmSync(gameDir, { recursive: true, force: true }));
  return { gameDir, active };
}

const save = (file, schema, value) => fs.writeFileSync(file, JSON.stringify({ schema_version: schema, value }));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

test('Controlify downgrades keep the new snapshot and both schemas keep their own profile settings', t => {
  const { gameDir, active } = gameFixture(t);
  save(path.join(active, 'controlify.json'), 15, 'new shared');
  save(path.join(active, 'profile-1.json'), 15, 'new controller');
  save(path.join(active, 'profile-2.json'), 8, 'old controller');
  const downgrade = prepareControlifyConfig(gameDir, 8);
  assert.equal(downgrade.changed, true);
  assert.equal(fs.existsSync(path.join(active, 'controlify.json')), false);
  assert.equal(read(path.join(active, 'profile-2.json')).value, 'old controller');
  assert.equal(read(path.join(downgrade.archived, 'profile-1.json')).value, 'new controller');
  save(path.join(active, 'controlify.json'), 8, 'old shared');
  assert.equal(prepareControlifyConfig(gameDir, 15).restored, true);
  assert.equal(read(path.join(active, 'controlify.json')).value, 'new shared');
  assert.equal(prepareControlifyConfig(gameDir, 8).restored, true);
  assert.equal(read(path.join(active, 'controlify.json')).value, 'old shared');
});

test('standard profile synchronization preserves an existing profile’s Controlify schema', t => {
  const standard = gameFixture(t);
  const target = gameFixture(t);
  save(path.join(standard.active, 'controlify.json'), 15, 'standard');
  save(path.join(target.active, 'controlify.json'), 8, 'profile');
  synchronizeProfileSettings({ standardGameDir: standard.gameDir, profileGameDir: target.gameDir });
  assert.deepEqual(read(path.join(target.active, 'controlify.json')), { schema_version: 8, value: 'profile' });
});
