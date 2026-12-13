'use strict';

const fs = require('node:fs');
const path = require('node:path');

const successfulInventoryCache = new Map();
const INVENTORY_CACHE_TTL_MS = 2 * 60 * 1000;

async function checkAssetInventory(indexPath, objectsDirectory, { fsModule = fs, concurrency = 16 } = {}) {
  try {
    const index = JSON.parse(await fsModule.promises.readFile(indexPath, 'utf8'));
    if (!index.objects || typeof index.objects !== 'object' || Array.isArray(index.objects)) return false;
    const assets = Object.values(index.objects);
    const prefixes = new Set();
    for (const asset of assets) {
      const hash = String(asset?.hash || '').trim();
      if (!/^[a-f0-9]{40}$/iu.test(hash)) return false;
      prefixes.add(hash.slice(0, 2));
    }

    let indexSignature = null;
    let cacheKey = '';
    if (fsModule === fs) {
      const indexStat = await fsModule.promises.stat(indexPath);
      indexSignature = `${indexStat.size}:${indexStat.mtimeMs}`;
      cacheKey = `${path.resolve(indexPath)}|${path.resolve(objectsDirectory)}`.toLowerCase();
      const cached = successfulInventoryCache.get(cacheKey);
      if (cached && Date.now() - cached.checkedAt < INVENTORY_CACHE_TTL_MS
          && cached.indexSignature === indexSignature) {
        const currentDirectories = await readDirectorySignatures(prefixes, objectsDirectory, fsModule, concurrency);
        if (currentDirectories && signaturesMatch(cached.directorySignatures, currentDirectories)) {
          cached.checkedAt = Date.now();
          return true;
        }
      }
    }

    let cursor = 0, valid = true;
    async function inspect() {
      while (valid && cursor < assets.length) {
        const asset = assets[cursor++];
        const hash = String(asset?.hash || '').trim();
        try {
          const stat = await fsModule.promises.stat(path.join(objectsDirectory, hash.slice(0, 2), hash));
          const expectedSize = Number(asset.size || 0);
          if (!stat.isFile() || (expectedSize > 0 && stat.size !== expectedSize)) valid = false;
        } catch { valid = false; }
      }
    }
    const workers = Math.max(1, Math.min(32, Math.trunc(Number(concurrency)) || 16));
    await Promise.all(Array.from({ length: Math.min(workers, assets.length) }, inspect));
    if (valid && cacheKey) {
      const directorySignatures = await readDirectorySignatures(prefixes, objectsDirectory, fsModule, concurrency);
      if (directorySignatures) {
        successfulInventoryCache.set(cacheKey, {
          checkedAt: Date.now(),
          indexSignature,
          directorySignatures
        });
        while (successfulInventoryCache.size > 8) {
          successfulInventoryCache.delete(successfulInventoryCache.keys().next().value);
        }
      }
    }
    return valid;
  } catch { return false; }
}

async function readDirectorySignatures(prefixes, objectsDirectory, fsModule, concurrency) {
  const names = [...prefixes];
  const signatures = new Map();
  let cursor = 0;
  let valid = true;
  const workerCount = Math.max(1, Math.min(32, Math.trunc(Number(concurrency)) || 16));
  await Promise.all(Array.from({ length: Math.min(workerCount, names.length) }, async () => {
    while (valid && cursor < names.length) {
      const prefix = names[cursor++];
      try {
        const stat = await fsModule.promises.stat(path.join(objectsDirectory, prefix));
        if (!stat.isDirectory()) { valid = false; break; }
        signatures.set(prefix, `${stat.size}:${stat.mtimeMs}`);
      } catch {
        valid = false;
      }
    }
  }));
  return valid ? signatures : null;
}

function signaturesMatch(expected, actual) {
  if (!(expected instanceof Map) || expected.size !== actual.size) return false;
  for (const [prefix, signature] of expected) {
    if (actual.get(prefix) !== signature) return false;
  }
  return true;
}

module.exports = { checkAssetInventory };
