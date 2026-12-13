'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

module.exports = async function verifyArtifacts(context) {
  // Validate release metadata and hashes without requiring Authenticode.
  if (process.platform !== 'win32') throw new Error('Windows release verification requires Windows.');
  if (context.artifactPaths.some(file => /[\\/]X-\d.*\.exe$/u.test(file))) {
    await require('./write-release-metadata').writeReleaseMetadata(context.outDir);
  }
  const args = ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'verify-windows-release.ps1'), '-Directory', context.outDir];
  if (!context.artifactPaths.some(file => /[\\/]X-\d.*\.exe$/u.test(file))) args.push('-ApplicationOnly');
  execFileSync('powershell.exe', args, { windowsHide: true, stdio: 'inherit' });
  return [];
};
