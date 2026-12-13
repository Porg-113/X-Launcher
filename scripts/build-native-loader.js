'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
require('./release-version').assertReleaseVersion(packageJson.version);
const repository = packageJson.build?.publish?.find((entry) => entry.provider === 'github');
if (!repository?.owner || !repository?.repo) throw new Error('GitHub update repository is not configured');
const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo');
const cargoPath = path.join(cargoHome, 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
const result = spawnSync(fs.existsSync(cargoPath) ? cargoPath : 'cargo', [
  'build', '--release', '--locked', '--manifest-path', path.join(root, 'native/file-loader/Cargo.toml'),
  '--bin', 'x-file-loader', '--bin', 'fast-restart', '--bin', 'launcher-bootstrap'
], {
  stdio: 'inherit', windowsHide: true,
  env: { ...process.env, X_LAUNCHER_VERSION: packageJson.version, X_LAUNCHER_REPOSITORY: `${repository.owner}/${repository.repo}` }
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
const name = process.platform === 'win32' ? 'x-file-loader.exe' : 'x-file-loader';
const output = path.join(root, 'assets/native');
fs.mkdirSync(output, { recursive: true });
fs.copyFileSync(path.join(root, 'native/file-loader/target/release', name), path.join(output, name));
const restartName = process.platform === 'win32' ? 'fast-restart.exe' : 'fast-restart';
fs.copyFileSync(path.join(root, 'native/file-loader/target/release', restartName), path.join(output, restartName));
const bootstrapName = process.platform === 'win32' ? 'launcher-bootstrap.exe' : 'launcher-bootstrap';
fs.copyFileSync(path.join(root, 'native/file-loader/target/release', bootstrapName), path.join(output, 'X Launcher.exe'));
// Ship dependency license texts with the executable.
const rustcPath = path.join(cargoHome, 'bin', process.platform === 'win32' ? 'rustc.exe' : 'rustc');
const compiler = spawnSync(fs.existsSync(rustcPath) ? rustcPath : 'rustc', ['-vV'], {
  encoding: 'utf8', windowsHide: true
});
const host = compiler.stdout?.match(/^host: (.+)$/m)?.[1].trim();
if (!host) throw new Error('Could not determine the Rust build target');
const metadata = spawnSync(fs.existsSync(cargoPath) ? cargoPath : 'cargo', [
  'metadata', '--locked', '--offline', '--format-version', '1',
  '--filter-platform', host,
  '--manifest-path', path.join(root, 'native/file-loader/Cargo.toml')
], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
if (metadata.status !== 0) throw new Error(metadata.stderr || 'Could not read native dependency licenses');
const packages = JSON.parse(metadata.stdout).packages;
for (const dependency of packages.filter((item) => item.source)) {
  const directory = path.dirname(dependency.manifest_path);
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !/^(?:licen[cs]e|copying|notice)(?:[._-]|$)/i.test(entry.name)) continue;
    const target = path.join(output, 'licenses', `${dependency.name}-${dependency.version}`);
    fs.mkdirSync(target, { recursive: true });
    fs.copyFileSync(path.join(directory, entry.name), path.join(target, entry.name));
  }
}
fs.writeFileSync(path.join(output, 'THIRD-PARTY.json'), JSON.stringify(packages.filter((item) => item.source)
  .map(({ name, version, license, repository }) => ({ name, version, license, repository })), null, 2));
console.log(`Native helpers ready: ${path.join(output, name)}, ${path.join(output, restartName)}, ${path.join(output, 'X Launcher.exe')}`);
