const test = require('node:test');
const assert = require('node:assert/strict');
const { fallbackPlan } = require('../src/core/mod-repair-plan');
const { planModRepair } = require('../src/core/native-file-loader');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('packaged Rust helper exposes the mod repair protocol', t => {
  const executable = path.join(__dirname, '../assets/native', process.platform === 'win32' ? 'x-file-loader.exe' : 'x-file-loader');
  if (!fs.existsSync(executable)) return t.skip('Build native helper first');
  const nodes = [{ path: 'silicon', reason: 'requires Minecraft 26.2' }];
  const result = spawnSync(executable, ['--plan-mod-repair'], {
    input: JSON.stringify(nodes), encoding: 'utf8', windowsHide: true
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), fallbackPlan(nodes));
});

test('repair closure preserves alternatives and identifies protected dependents', async () => {
  const nodes = [
    { path: 'dependent', protected: true, requires: [['cookery']] },
    { path: 'cookery', reason: 'breaks kaleidoscope_end' },
    { path: 'silicon', reason: 'requires Minecraft 26.2' },
    { path: 'safe', requires: [['cookery', 'alternative']] },
    { path: 'alternative' }
  ];
  const expected = fallbackPlan(nodes);
  assert.deepEqual(Object.keys(expected.disabled).sort(), ['cookery', 'dependent', 'silicon']);
  assert.deepEqual(expected.blocked, ['dependent']);
  assert.deepEqual(await planModRepair(nodes), expected);
});
