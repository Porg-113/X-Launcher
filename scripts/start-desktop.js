'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
let canFastStart = false;
const forceNativeBuild = args.includes('--build-native');
const development = args.includes('--dev');
const profile = development ? 'debug' : 'release';
const candidates = ['x-launcher-desktop.exe', 'X Launcher App.exe']
  .map(name => path.join(root, 'src-tauri/target', profile, name));
function newest(directory) {
  if (!fs.existsSync(directory)) return 0;
  const stat = fs.statSync(directory);
  if (!stat.isDirectory()) return stat.mtimeMs;
  return fs.readdirSync(directory).reduce((time, name) => Math.max(time, newest(path.join(directory, name))), stat.mtimeMs);
}
const executable = candidates
  .filter(file => fs.existsSync(file))
  .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || candidates[0];
if (fs.existsSync(executable)) {
  const inputs = [
    'index.html', 'app.bundle.js', 'app.parts', 'styles.css', 'modern-launcher.css',
    'src/preload.js', 'src/desktop', 'src-tauri/src', 'src-tauri/build.rs',
    'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml',
    'assets/icons', 'assets/fonts', 'assets/mod-icons', 'assets/skins', 'assets/winter-theme',
    'node_modules/skinview3d/bundles'
  ];
  canFastStart = fs.statSync(executable).mtimeMs >= Math.max(...inputs.map(file => newest(path.join(root, file))));
}
if (canFastStart && !args.includes('--electron') && !forceNativeBuild) {
  const child = spawn(executable, args, {
    cwd: root,
    env: { ...process.env, X_LAUNCHER_NODE: process.execPath },
    stdio: 'inherit',
    windowsHide: true
  });
  child.on('exit', code => { process.exitCode = code || 0; });
} else if (args.includes('--electron') || !forceNativeBuild) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [root, ...args.filter(arg => !['--electron', '--dev', '--build-native'].includes(arg))], { cwd: root, env, stdio: 'inherit', windowsHide: true });
  child.on('exit', code => { process.exitCode = code || 0; });
} else {
  const run = (exe, parameters) => {
    const result = spawnSync(exe, parameters, { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status) process.exit(result.status);
  };
  run(process.execPath, ['scripts/prepare-tauri.js']);
  const cargo = path.join(process.env.CARGO_HOME || path.join(require('node:os').homedir(), '.cargo'), 'bin/cargo.exe');
  const development = args.includes('--dev');
  const profile = development ? 'debug' : 'release';
  const candidates = ['x-launcher-desktop.exe', 'X Launcher App.exe'].map(name => path.join(root, 'src-tauri/target', profile, name));
  let executable = candidates.filter(file => fs.existsSync(file)).sort((a,b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || candidates[0];
  function newest(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).reduce((time, entry) => {
      const file = path.join(directory, entry.name);
      return Math.max(time, entry.isDirectory() ? newest(file) : fs.statSync(file).mtimeMs);
    }, 0);
  }
  const changed = Math.max(newest(path.join(root, 'src-tauri/src')), newest(path.join(root, 'build/tauri-ui')), fs.statSync(path.join(root, 'src-tauri/tauri.conf.json')).mtimeMs,
    fs.statSync(path.join(root, 'src-tauri/Cargo.toml')).mtimeMs);
  if (!fs.existsSync(executable) || fs.statSync(executable).mtimeMs < changed) {
    console.log('Building the native launcher. This is only needed after Rust changes.');
    run(fs.existsSync(cargo) ? cargo : 'cargo', ['build', ...(development ? [] : ['--release']), '--locked', '--manifest-path', 'src-tauri/Cargo.toml']);
    executable = candidates[0];
  }
  const child = spawn(executable, args.filter(arg => arg !== '--build-native'), { cwd: root, env: { ...process.env, X_LAUNCHER_NODE: process.execPath }, stdio: 'inherit', windowsHide: true });
  child.on('exit', code => { process.exitCode = code || 0; });
}
