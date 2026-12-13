'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const cargoBin = path.join(process.env.CARGO_HOME || path.join(require('node:os').homedir(), '.cargo'), 'bin');
process.env.PATH = `${cargoBin}${path.delimiter}${process.env.PATH || ''}`;
function run(executable, args) {
  const result = spawnSync(executable, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status) process.exit(result.status);
}
run(process.execPath, ['scripts/build-native-loader.js']);
run(process.execPath, ['scripts/sync-performance-assets.js']);
run(process.execPath, ['scripts/prepare-tauri.js', '--bundle']);
run(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', '--bundles', 'nsis']);
const directory = path.join(root, 'src-tauri/target/release/bundle/nsis');
const installer = fs.readdirSync(directory).find(name => name.endsWith('.exe'));
if (!installer) throw new Error('Native installer was not generated');
const version = require('../package.json').version;
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
for (const name of [`X-${version}.exe`, `X-Tauri-${version}.exe`]) fs.copyFileSync(path.join(directory, installer), path.join(root, 'dist', name));
const bytes = fs.readFileSync(path.join(directory, installer));
fs.writeFileSync(path.join(root, 'dist/tauri-update.json'), JSON.stringify({
  version, file: `X-Tauri-${version}.exe`, size: bytes.length,
  sha512: require('node:crypto').createHash('sha512').update(bytes).digest('base64')
}, null, 2));
console.log(`Native installer ready: dist/X-${version}.exe`);
