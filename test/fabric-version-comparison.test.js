'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const compareFabricVersions = require('../src/core/compare-fabric-versions');
const readSplitSource = require('./read-split-source');

test('Fabric version ordering places final releases after release candidates and ignores build metadata', () => {
  for (const [a, b] of [['26.3', '26.3-rc.3'], ['26.3-rc.10', '26.3-rc.3'], ['26.3-rc.3', '26.3-'], ['0.19.5', '0.19.4']]) {
    assert.ok(compareFabricVersions(a, b) > 0, `${a} > ${b}`);
    assert.ok(compareFabricVersions(b, a) < 0);
  }
  assert.equal(compareFabricVersions('1.14.0+26.3', '1.14.0+other'), 0);
  assert.equal(compareFabricVersions('26.3', '26.3.0'), 0);
});

test('Presence Footsteps release candidate requirement passes in both installation and archive checks', () => {
  const engine = fs.readFileSync(path.join(__dirname, '../src/core/mods-engine.js'), 'utf8');
  const engineHelpers = engine.slice(engine.indexOf('  function normalizeComparableVersion('), engine.indexOf('  function getActiveManifestRecords('));
  const main = readSplitSource(path.join(__dirname, '../src/main.js'));
  const mainHelpers = main.slice(main.indexOf('function normalizeMinecraftRequirementVersionName('), main.indexOf('function minecraftVersionSatisfiesRequirement('));
  const installMatches = vm.runInNewContext(`${engineHelpers}; modVersionSatisfies`, { compareFabricVersions });
  const archiveMatches = vm.runInNewContext(`${mainHelpers}; minecraftVersionSatisfiesToken`, { compareFabricVersions });
  for (const matches of [installMatches, archiveMatches]) {
    assert.equal(matches('>=26.3-rc.3', '26.3'), true);
    assert.equal(matches('>=26.3-rc.3', '26.3-rc.2'), false);
    assert.equal(matches('>=26.3-rc.3', '26.2'), false);
    assert.equal(matches('~26.3-', '26.3'), true);
    assert.equal(matches('~26.3-', '26.4'), false);
    assert.equal(matches('>=0.19.5', '0.19.4'), false);
    assert.equal(matches('>=0.19.5', '0.19.5'), true);
  }
});
