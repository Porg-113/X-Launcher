'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const ui = path.join(root, 'build/tauri-ui');
const runtime = path.join(root, 'build/tauri-runtime');
function writeIfChanged(file, value) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === value) return;
  fs.writeFileSync(file, value);
}
require('./build-renderer')();
fs.mkdirSync(ui, { recursive: true });
fs.mkdirSync(runtime, { recursive: true });
const copy = (from, to) => fs.cpSync(path.join(root, from), to, { recursive: true, preserveTimestamps: true,
  filter(source, target) {
    const stat = fs.statSync(source);
    if (stat.isDirectory()) return true;
    try { const saved = fs.statSync(target); return stat.size !== saved.size || Math.abs(stat.mtimeMs - saved.mtimeMs) > 1; }
    catch { return true; }
  } });
for (const name of ['app.js', 'app.bundle.js', 'styles.css', 'modern-launcher.css', 'app.parts']) copy(name, path.join(ui, name));
for (const name of ['icons', 'fonts', 'skins', 'winter-theme', 'no-hover-hints.js']) {
  copy(`assets/${name}`, path.join(ui, 'assets', name));
}
if (fs.existsSync(path.join(root, 'assets/mod-icons'))) {
  copy('assets/mod-icons', path.join(ui, 'assets/mod-icons'));
}
copy('node_modules/skinview3d/bundles', path.join(ui, 'vendor/skinview3d'));
const oldUiModules = path.resolve(ui, 'node_modules');
if (oldUiModules.startsWith(path.resolve(ui) + path.sep)) fs.rmSync(oldUiModules, { recursive: true, force: true });
const preload = fs.readFileSync(path.join(root, 'src/preload.js'), 'utf8')
  .replace("require('electron')", 'window.__xTauriBridge');
writeIfChanged(path.join(ui, 'desktop-preload.js'), `(() => { const process = { argv: ['--x-client-renderer-bundle'] };\n${preload}\n})();`);
copy('src/desktop/browser-bridge.js', path.join(ui, 'desktop-bridge.js'));
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace('<head>', '<head>\n<script src="desktop-bridge.js"></script>\n<script src="desktop-preload.js"></script>');
writeIfChanged(path.join(ui, 'index.html'), html);
// Keep packaged data and existing profile paths compatible during migration.
for (const name of ['src', 'package.json', 'icons']) copy(name, path.join(runtime, name));
copy('src/core/update-supervisor.ps1', path.join(runtime, 'update-supervisor.ps1'));
writeIfChanged(path.join(runtime, 'app-update.yml'), 'provider: github\nowner: Porg-113\nrepo: X-Launcher\n');
if (!fs.existsSync(path.join(runtime, 'node.exe'))) fs.copyFileSync(process.execPath, path.join(runtime, 'node.exe'));
if (process.argv.includes('--bundle')) {
  copy('assets', path.join(runtime, 'assets'));
  const { execFileSync } = require('node:child_process');
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  // Ask npm for the production dependency closure, preserving nested layouts.
  const output = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `${npm} ls --omit=dev --parseable --all`], { cwd: root, encoding: 'utf8', windowsHide: true });
  for (const directory of output.trim().split(/\r?\n/).slice(1)) {
    const relative = path.relative(root, directory);
    if (!relative.startsWith('node_modules' + path.sep) || relative.includes('..')) continue;
    fs.cpSync(directory, path.join(runtime, relative), { recursive: true });
  }
}
console.log('Tauri UI and backend prepared.');
