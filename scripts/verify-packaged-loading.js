'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const directory = path.resolve(process.argv[2] || path.join(root, 'build/native-loader-smoke/win-unpacked'));

if (process.env.X_LAUNCHER_PACKAGE_PROBE === '1') {
  const base = path.join(directory, 'resources/app.asar');
  const titles = require(path.join(base, 'node_modules/prismarine-auth/src/common/Titles'));
  if (!titles.MinecraftJava) throw new Error('Packaged startup authentication metadata is missing');
  const loader = require(path.join(base, 'src/core/native-file-loader.js'));
  const archive = path.join(root, 'assets/required-mods/x-launcher-menu-26.3.jar');
  loader.primeArchives([archive]).then(() => {
    const entry = loader.getEntry(archive, 'fabric.mod.json');
    if (!entry) throw new Error('Packaged native helper did not return the mod manifest');
    const bundledArchive = path.join(base, 'assets/required-mods/x-launcher-menu-26.3.jar');
    const { readZipEntry } = require(path.join(base, 'src/core/zip-entry-reader.js'));
    const targetedManifest = JSON.parse(readZipEntry(bundledArchive, 'fabric.mod.json')).id;
    const hashFile = require(path.join(base, 'src/core/hash-file.js'));
    const expectedHash = require('node:crypto').createHash('sha1').update(fs.readFileSync(bundledArchive)).digest('hex');
    require('node:assert/strict').equal(hashFile(bundledArchive), expectedHash);
    console.log(JSON.stringify({ nativeManifest: JSON.parse(entry).id,
      targetedManifest,
      rendererBundleBytes: fs.statSync(path.join(base, 'app.bundle.js')).size }));
  }).catch((error) => { console.error(error); process.exitCode = 1; });
} else {
  const result = spawnSync(path.join(directory, 'X Launcher App.exe'), [__filename, directory], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', X_LAUNCHER_PACKAGE_PROBE: '1' },
    encoding: 'utf8', windowsHide: true, timeout: 20000
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0 || !result.stdout.includes('nativeManifest')) {
    throw new Error(`Packaged loading probe failed: status=${result.status} signal=${result.signal}`);
  }
}
