'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { checkAssetInventory } = require('../src/core/asset-inventory');

async function benchmark() {
  const assets = path.join(process.env.APPDATA, '.minecraft/assets');
  const index = process.argv[2] || path.join(assets, 'indexes/34.json');
  const objects = path.join(path.dirname(path.dirname(index)), 'objects');
  const start = performance.now();
  const entries = Object.values(JSON.parse(fs.readFileSync(index, 'utf8')).objects);
  const previous = entries.every(asset => {
    const file = path.join(objects, asset.hash.slice(0, 2), asset.hash);
    return fs.existsSync(file) && (!asset.size || fs.statSync(file).size === asset.size);
  });
  const previousMs = performance.now() - start;
  const parallelStart = performance.now();
  const current = await checkAssetInventory(index, objects);
  const parallelMs = performance.now() - parallelStart;
  assert.equal(current, previous);
  console.log(JSON.stringify({ assets: entries.length, complete: current,
    previousMs: +previousMs.toFixed(1), parallelMs: +parallelMs.toFixed(1) }, null, 2));
}

benchmark().catch(error => { console.error(error); process.exitCode = 1; });
