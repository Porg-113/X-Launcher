'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { verifyUpdateFile } = require('../src/core/windows-security');

async function rollback() {
  if (process.platform !== 'win32') throw new Error('Windows rollback requires Windows.');
  const directory = path.join(process.env.APPDATA, '.minecraft-launcher', 'update-recovery');
  const journal = JSON.parse(fs.readFileSync(path.join(directory, 'journal.json'), 'utf8'));
  if (!journal.rollbackAvailable) throw new Error(journal.rollbackReason || 'No previous installer is available.');
  const installer = path.join(directory, 'previous-installer.exe');
  await verifyUpdateFile(installer, { sha512: journal.previousSha512 });
  const script = path.join(directory, `supervisor-${journal.token}.ps1`);
  fs.appendFileSync(path.join(directory, 'rollback.log'), `${new Date().toISOString()} Starting installer for ${journal.currentVersion}\n`);
  await new Promise((resolve, reject) => {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const installerProcess = spawn(executable, ['-NoProfile', '-NonInteractive', '-File', script, '-Recover'], {
      windowsHide: true, stdio: 'inherit', env: { ...process.env, X_LAUNCHER_UPDATE_JOURNAL: path.join(directory, 'journal.json'), X_LAUNCHER_UPDATE_TOKEN: journal.token }
    });
    installerProcess.on('error', reject);
    installerProcess.on('exit', code => code === 0 ? resolve() : reject(new Error(`Rollback installer failed with exit code ${code}.`)));
  });
  fs.appendFileSync(path.join(directory, 'rollback.log'), `${new Date().toISOString()} Rollback installer completed\n`);
}

if (require.main === module) rollback().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = rollback;
