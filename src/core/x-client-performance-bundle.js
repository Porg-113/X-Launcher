'use strict';
const fs = require('node:fs');
const path = require('node:path');

module.exports = function createPerformanceBundle(requiredModsDir) {
  const directory = path.join(requiredModsDir, 'x-client-performance');
  const catalog = JSON.parse(fs.readFileSync(path.join(directory, 'catalog.json'), 'utf8'));
  const assets = {};
  for (const entry of catalog.ports) {
    if (!/^\d+(?:\.\d+)+$/.test(entry.minecraft) || path.basename(entry.artifact) !== entry.artifact)
      throw new Error('Invalid bundled X-Client Performance version');
    assets[entry.minecraft] = path.join(directory, entry.artifact);
  }
  return {
    projectId: 'x-client-performance', slug: 'x-client-performance', title: 'X-Client Performance',
    description: 'Item-Geometrie-Cache für 26.x, optionale Monitor-Synchronisierung und Performance-Messungen.',
    fileName: 'x-client-performance.jar', versionNumber: catalog.version,
    versionName: `X-Client Performance ${catalog.version}`, minecraftVersions: Object.keys(assets),
    assetPathByMinecraftVersion: assets, profileOption: 'installXClientPerformance',
    canDisable: true, skipUnsupportedVersions: true
  };
};
