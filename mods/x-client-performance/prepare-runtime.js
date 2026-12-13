'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { root, minecraft } = require('./build');
const { json, download } = require('./prepare-ports');
async function pool(items, callback, concurrency = 8) {
  const queue = [...items];
  await Promise.all(Array.from({ length: concurrency }, async () => { for (let item; (item = queue.shift());) await callback(item); }));
}
async function prepareRuntime(version, assets = true) {
  const work = path.join(root, 'build/ports', version);
  const metadata = JSON.parse(fs.readFileSync(path.join(work, 'minecraft.json'), 'utf8'));
  const nativeJars = [];
  await pool(metadata.libraries, async library => {
    let allowed = !library.rules?.length;
    for (const rule of library.rules || []) if (!rule.os?.name || rule.os.name === 'windows') allowed = rule.action === 'allow';
    if (!allowed) return;
    const artifact = library.downloads?.artifact;
    if (artifact && (!library.name.includes(':natives-') || /:natives-windows$/.test(library.name))) {
      if (!fs.existsSync(path.join(minecraft, 'libraries', artifact.path)))
        await download(artifact.url, path.join(work, 'libraries', artifact.path), artifact.sha1);
    }
    const classifier = library.natives?.windows?.replace('${arch}', '64');
    const native = classifier && library.downloads?.classifiers?.[classifier];
    if (native) {
      const local = path.join(minecraft, 'libraries', native.path);
      const target = fs.existsSync(local) ? local : path.join(work, 'libraries', native.path);
      if (target !== local) await download(native.url, target, native.sha1);
      nativeJars.push(target);
    }
  });
  fs.writeFileSync(path.join(work, 'runtime.json'), JSON.stringify({ nativeJars }, null, 2));
  if (!assets) return;
  const index = await json(metadata.assetIndex.url);
  const assetRoot = path.join(root, 'build/runtime-assets');
  fs.mkdirSync(path.join(assetRoot, 'indexes'), { recursive: true });
  fs.writeFileSync(path.join(assetRoot, 'indexes', `${metadata.assetIndex.id}.json`), JSON.stringify(index));
  const objects = [...new Map(Object.values(index.objects).map(object => [object.hash, object])).values()];
  await pool(objects, async object => {
    const relative = path.join('objects', object.hash.slice(0, 2), object.hash);
    const target = path.join(assetRoot, relative);
    if (fs.existsSync(target) && fs.statSync(target).size === object.size) return;
    const local = path.join(minecraft, 'assets', relative);
    if (fs.existsSync(local) && fs.statSync(local).size === object.size) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(local, target);
    } else await download(`https://resources.download.minecraft.net/${object.hash.slice(0, 2)}/${object.hash}`, target, object.hash);
  });
  console.log(`Prepared runtime ${version}: ${objects.length} assets, native libraries in isolated build cache`);
}
module.exports = { prepareRuntime };
if (require.main === module) (async () => {
  for (const version of process.argv.slice(2)) await prepareRuntime(version);
})().catch(error => { console.error(error); process.exitCode = 1; });
