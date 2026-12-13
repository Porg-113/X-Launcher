'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { root, minecraft } = require('./build');
async function json(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`${response.status}: ${url}`);
  return response.json();
}
async function download(url, target, sha1) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target) && (!sha1 || crypto.createHash('sha1').update(fs.readFileSync(target)).digest('hex') === sha1)) return;
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`${response.status}: ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha1 && crypto.createHash('sha1').update(bytes).digest('hex') !== sha1) throw new Error(`Invalid SHA-1: ${url}`);
  fs.writeFileSync(target, bytes);
}
async function prepare() {
  const manifest = await json('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
  const fabric = await json('https://meta.fabricmc.net/v2/versions/game');
  const releases = manifest.versions.filter(version => version.type === 'release');
  const first = releases.findIndex(version => version.id === '1.14');
  if (first < 0) throw new Error('Minecraft 1.14 missing from release manifest');
  const selected = releases.slice(0, first + 1).reverse();
  const ports = selected.map(version => ({ minecraft: version.id,
    loader: 'fabric', availableFromLoader: fabric.some(entry => entry.version === version.id && entry.stable),
    adapter: ['26.3', '26.4'].includes(version.id) ? 'sdl-surface' : version.id.startsWith('26.') ? 'glfw-surface' : 'glfw-classic',
    status: ['26.2', '26.3'].includes(version.id) ? 'smoke-tested' : 'pending',
    metadataUrl: version.url }));
  fs.writeFileSync(path.join(root, 'ports.json'), JSON.stringify({ firstRelease: '1.14', latestRelease: manifest.latest.release,
    includeSnapshots: false, generatedAt: new Date().toISOString(), ports }, null, 2) + '\n');
  const queue = [...ports];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let port; (port = queue.shift());) {
      if (!port.availableFromLoader) throw new Error(`Fabric does not advertise ${port.minecraft}`);
      const work = path.join(root, 'build', 'ports', port.minecraft);
      fs.mkdirSync(work, { recursive: true });
      const metadata = await json(port.metadataUrl);
      fs.writeFileSync(path.join(work, 'minecraft.json'), JSON.stringify(metadata, null, 2));
      const local = path.join(minecraft, 'versions', port.minecraft, `${port.minecraft}.jar`);
      const client = fs.existsSync(local) ? local : path.join(work, 'client.jar');
      if (!fs.existsSync(local)) await download(metadata.downloads.client.url, client, metadata.downloads.client.sha1);
      if (port.adapter === 'glfw-classic') {
        const yarn = await json(`https://meta.fabricmc.net/v2/versions/yarn/${port.minecraft}`);
        const mapping = yarn.find(version => version.stable) || yarn[0];
        if (!mapping) throw new Error(`Missing Yarn mappings for ${port.minecraft}`);
        const mappingPath = `net/fabricmc/yarn/${mapping.version}/yarn-${mapping.version}-v2.jar`;
        await download(`https://maven.fabricmc.net/${mappingPath}`, path.join(work, 'yarn.jar'));
        await download(`https://maven.fabricmc.net/net/fabricmc/intermediary/${port.minecraft}/intermediary-${port.minecraft}-v2.jar`, path.join(work, 'intermediary.jar'));
      }
      fs.writeFileSync(path.join(work, 'input.json'), JSON.stringify({ client, java: metadata.javaVersion?.majorVersion || 8 }, null, 2));
      console.log(`Prepared ${port.minecraft} (${port.adapter})`);
    }
  }));
  console.log(`Prepared ${ports.length} releases, ${ports[0].minecraft} through ${ports.at(-1).minecraft}`);
}
module.exports = { prepare, json, download };
if (require.main === module) prepare().catch(error => { console.error(error); process.exitCode = 1; });
