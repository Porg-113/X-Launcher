'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { synchronizeProfileSettings } = require('../src/core/profile-settings-sync');
const readSplitSource = require('./read-split-source');
const root = path.join(__dirname, '..');

test('profiles inherit changed default options, mod configuration and client settings without copying mods or worlds', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-defaults-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const standard = path.join(directory, 'default'), profile = path.join(directory, 'profile');
  const write = (base, name, content) => { const file = path.join(base, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); };
  write(standard, 'options.txt', 'fov:90\nsound:0.7\n');
  write(profile, 'options.txt', 'fov:60\nprofileOnly:true\n');
  write(standard, 'config/example.json', '{"enabled":true}');
  write(profile, 'config/example.json', '{"enabled":false}');
  write(profile, 'config/profile-only.json', 'keep');
  write(standard, 'custom-mods/settings.txt', 'default client settings');
  write(profile, 'mods/settings.txt', 'old client settings');
  write(profile, 'mods/profile.jar', 'keep');
  write(profile, 'saves/world/level.dat', 'keep');
  const options = { standardGameDir: standard, profileGameDir: profile,
    standardModsDir: path.join(standard, 'custom-mods') };
  synchronizeProfileSettings(options);
  assert.equal(fs.readFileSync(path.join(profile, 'options.txt'), 'utf8'), 'fov:90\nsound:0.7\nprofileOnly:true\n');
  assert.equal(fs.readFileSync(path.join(profile, 'config/example.json'), 'utf8'), '{"enabled":true}');
  assert.equal(fs.readFileSync(path.join(profile, 'mods/settings.txt'), 'utf8'), 'default client settings');
  for (const file of ['config/profile-only.json', 'mods/profile.jar', 'saves/world/level.dat']) {
    assert.equal(fs.readFileSync(path.join(profile, file), 'utf8'), 'keep');
  }
  assert.deepEqual(synchronizeProfileSettings(options), { optionLines: 0, configFiles: 0 });
  write(standard, 'options.txt', 'fov:100\nsound:0.7\n');
  synchronizeProfileSettings(options);
  assert.match(fs.readFileSync(path.join(profile, 'options.txt'), 'utf8'), /^fov:100/m);
  assert.equal(fs.readFileSync(path.join(standard, 'options.txt'), 'utf8'), 'fov:100\nsound:0.7\n');
  assert.deepEqual(synchronizeProfileSettings({ standardGameDir: standard, profileGameDir: standard }), { optionLines: 0, configFiles: 0 });
});

test('profile creation, duplication and launching apply default settings automatically', () => {
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const create = main.slice(main.indexOf('async function createPack('), main.indexOf('async function duplicatePack('));
  const launch = main.slice(main.indexOf('async function startMinecraftProcess('));
  assert.match(create, /synchronizeProfileSettings\(/);
  assert.match(launch, /synchronizeProfileSettings\([\s\S]*?standardModsDir: getConfiguredStandardModsDir\(\)/);
  const duplicate = main.slice(main.indexOf('async function duplicatePack('));
  assert.match(duplicate, /synchronizeProfileSettings\(/);
});
