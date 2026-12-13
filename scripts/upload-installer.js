'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function uploadInstaller(run = spawnSync, root = path.resolve(__dirname, '..')) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  require('./release-version').assertReleaseVersion(version);
  const installer = path.join(root, 'dist', `X-${version}.exe`);
  if (!fs.existsSync(installer)) throw new Error(`Installer fehlt: ${installer}. Zuerst npm run build:installer ausführen.`);
  const nativeMetadata = path.join(root, 'dist', 'tauri-update.json');
  let nativeArtifacts = null;
  if (fs.existsSync(nativeMetadata)) {
    const data = JSON.parse(fs.readFileSync(nativeMetadata, 'utf8'));
    const nativeInstaller = path.join(root, 'dist', `X-Tauri-${version}.exe`);
    const bytes = fs.readFileSync(nativeInstaller);
    const digest = require('node:crypto').createHash('sha512').update(bytes).digest('base64');
    if (data.version !== version || data.file !== path.basename(nativeInstaller) || data.size !== bytes.length || data.sha512 !== digest
      || require('node:crypto').createHash('sha512').update(fs.readFileSync(installer)).digest('base64') !== digest) throw new Error('Native release verification failed; nothing was uploaded.');
    nativeArtifacts = [installer, nativeInstaller, nativeMetadata];
  }
  // Validate the unsigned build's manifest and hashes before making remote changes.
  if (!nativeArtifacts) {
  const verified = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'verify-windows-release.ps1')],
    { cwd: root, windowsHide: true, stdio: 'inherit', shell: false });
  if (verified.error || verified.status !== 0) throw new Error('Release verification failed; nothing was uploaded.');
  const blockmap = `${installer}.blockmap`, metadata = path.join(root, 'dist', 'latest.yml');
  const payload = path.join(root, 'dist', `X-${version}-app.zip`);
  const prelaunch = path.join(root, 'dist', 'prelaunch.json');
  if (!fs.existsSync(payload) || !fs.existsSync(prelaunch)) throw new Error('Rust prelaunch update payload is missing. Rebuild the release.');
  const update = JSON.parse(fs.readFileSync(prelaunch, 'utf8'));
  const digest = require('node:crypto').createHash('sha512').update(fs.readFileSync(payload)).digest('base64');
  if (update.schema !== 1 || update.version !== version || update.size !== fs.statSync(payload).size || update.sha512 !== digest) throw new Error('Rust prelaunch payload verification failed.');
  }
  const artifacts = nativeArtifacts || [installer, `${installer}.blockmap`, path.join(root, 'dist', 'latest.yml'),
    path.join(root, 'dist', `X-${version}-app.zip`), path.join(root, 'dist', 'prelaunch.json')];
  const repo = 'Porg-113/X-Launcher';
  const tag = `v${version}`;
  const description = `X Launcher ${version}`;
  const invoke = (args, quiet = false) => {
    const result = run('gh', args, { cwd: root, windowsHide: true, stdio: quiet ? 'ignore' : 'inherit', shell: false });
    if (result.error) throw new Error(`GitHub CLI nicht verfuegbar: ${result.error.message}`);
    return result.status === 0;
  };
  if (!invoke(['auth', 'status'], true)) throw new Error('GitHub-Anmeldung fehlt. Bitte gh auth login ausfuehren.');
  if (!invoke(['release', 'view', tag, '--repo', repo], true)) {
    if (!invoke(['release', 'create', tag, '--repo', repo, '--draft', '--title', description, '--notes', description])) {
      throw new Error('GitHub-Release konnte nicht erstellt werden.');
    }
  } else if (!invoke(['release', 'view', tag, '--repo', repo, '--json', 'isDraft', '--jq', 'if .isDraft then true else error("Published releases are immutable; increment the version") end'])) {
    throw new Error('Published releases are immutable. Increment the version or resume a draft.');
  }
  if (!invoke(['release', 'upload', tag, ...artifacts, '--repo', repo, '--clobber'])) throw new Error('Installer-Upload fehlgeschlagen.');
  if (!invoke(['release', 'edit', tag, '--repo', repo, '--title', description, '--notes', description, '--draft=false', '--prerelease=false', '--latest'])) throw new Error('Release publication failed; uploaded assets remain in the draft.');
  console.log(`Installer hochgeladen: https://github.com/${repo}/releases/tag/${tag}`);
}

if (require.main === module) {
  try { uploadInstaller(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { uploadInstaller };
