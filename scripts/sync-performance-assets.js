'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function syncPerformanceAssets() {
  const root = path.join(__dirname, '..');
  const source = path.join(root, 'mods/x-client-performance');
  const catalog = JSON.parse(fs.readFileSync(path.join(source, 'ports.json'), 'utf8'));
  const destination = path.join(root, 'assets/required-mods/x-client-performance');
  fs.mkdirSync(destination, { recursive: true });
  const ports = catalog.ports.map(port => {
    if (!/^\d+(?:\.\d+)+$/.test(port.minecraft) || path.basename(port.artifact) !== port.artifact)
      throw new Error('Invalid performance release metadata');
    const releaseFile = path.join(source, 'dist', port.artifact);
    const bundledFile = path.join(destination, port.artifact);
    const hasLocalRelease = fs.existsSync(releaseFile);
    const bytes = fs.readFileSync(hasLocalRelease ? releaseFile : bundledFile);
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== port.sha256)
      throw new Error(`Performance release must be revalidated before bundling: ${port.minecraft}`);
    if (hasLocalRelease) fs.writeFileSync(bundledFile, bytes);
    return { minecraft: port.minecraft, artifact: port.artifact, sha256: port.sha256 };
  });
  fs.writeFileSync(path.join(destination, 'catalog.json'), JSON.stringify({ version: require('../mods/x-client-performance/package.json').version, ports }, null, 2) + '\n');
  return ports.length;
}
module.exports = syncPerformanceAssets;
if (require.main === module) console.log(`Bundled ${syncPerformanceAssets()} X-Client Performance releases`);
