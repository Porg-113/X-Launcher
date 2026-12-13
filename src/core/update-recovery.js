'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const security = require('./windows-security');

function createUpdateRecovery({ configDir, logger = console, spawnImpl = spawn } = {}) {
  const directory = path.join(configDir, 'update-recovery');
  const journalFile = path.join(directory, 'journal.json');
  const read = () => fs.existsSync(journalFile) ? JSON.parse(fs.readFileSync(journalFile, 'utf8')) : null;
  const write = journal => {
    fs.mkdirSync(directory, { recursive: true });
    const temp = `${journalFile}.tmp-${process.pid}`;
    fs.writeFileSync(temp, JSON.stringify(journal, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.renameSync(temp, journalFile); } catch (error) {
      try { fs.unlinkSync(temp); } catch { /* Original state remains intact. */ }
      throw error;
    }
  };
  return {
    isFailedVersion(version) {
      try {
        const journal = read();
        return journal?.targetVersion === version && ['recovery-required', 'rolled-back', 'recovered', 'installing', 'awaiting-health'].includes(journal.status);
      } catch (error) {
        logger.error('Unreadable update recovery state; automatic installation blocked', { error: error.message });
        return true;
      }
    },
    async prepare({ previousInstaller, currentVersion, targetVersion, installer, sha512, appExecutable, restartHelper }) {
      // Preserve installers independently of electron-updater's mutable cache.
      previousInstaller ||= path.join(directory, 'installers', `${currentVersion}.exe`);
      const journal = { status: 'prepared', currentVersion, targetVersion, installer, sha512, appExecutable, restartHelper,
        parentPid: process.pid, token: crypto.randomUUID(), preparedAt: new Date().toISOString(), rollbackAvailable: false };
      if (previousInstaller && fs.existsSync(previousInstaller)) {
        try {
          fs.mkdirSync(directory, { recursive: true });
          const saved = path.join(directory, 'previous-installer.exe');
          const temporary = `${saved}.tmp-${process.pid}`;
          try {
            await fs.promises.copyFile(previousInstaller, temporary);
            await fs.promises.rename(temporary, saved);
          } finally {
            await fs.promises.unlink(temporary).catch(() => {});
          }
          journal.previousSha512 = await security.sha512(saved);
          journal.rollbackAvailable = true;
        } catch (error) {
          logger.warn('Previous installer cannot be used for rollback', { code: error.code || '', error: error.message });
          journal.rollbackReason = 'Kein vorheriger Installer vorhanden.';
        }
      } else journal.rollbackReason = 'Kein Installer der aktuellen Version für die Wiederherstellung vorhanden.';
      write(journal);
      logger.info('Update recovery journal prepared', { currentVersion, targetVersion, rollbackAvailable: journal.rollbackAvailable });
      return journal;
    },
    async resumePreparedUpdate({ currentVersion, appExecutable, restartHelper }) {
      let journal;
      try { journal = read(); } catch (error) {
        logger.error('Interrupted update journal cannot be read', { error: error.message });
        return false;
      }
      if (!journal || journal.status !== 'prepared'
        || journal.currentVersion !== currentVersion
        || journal.targetVersion === currentVersion) return false;

      try {
        await security.verifyUpdateFile(journal.installer, { sha512: journal.sha512 });
      } catch (error) {
        logger.error('Interrupted update installer failed verification', { error: error.message });
        return false;
      }

      // A manual launch after a failed handoff adopts the verified pending
      // installer and gives the supervisor this fresh process to wait for.
      journal.parentPid = process.pid;
      journal.token = crypto.randomUUID();
      journal.appExecutable = appExecutable;
      journal.restartHelper = restartHelper || journal.restartHelper;
      journal.preparedAt = new Date().toISOString();
      write(journal);
      logger.warn('Resuming a verified update after an interrupted launcher exit', {
        currentVersion, targetVersion: journal.targetVersion
      });
      return true;
    },
    async startSupervisor(script) {
      const journal = read();
      if (!journal || journal.status !== 'prepared') throw new Error('Update recovery was not prepared.');
      const stagedScript = path.join(directory, `supervisor-${journal.token}.ps1`);
      const stagedLauncher = path.join(directory, `update-launcher-${journal.token}.exe`);
      fs.copyFileSync(script, stagedScript);
      const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      if (!journal.restartHelper || !fs.existsSync(journal.restartHelper)) {
        throw new Error('The packaged update launcher helper is missing.');
      }
      fs.copyFileSync(journal.restartHelper, stagedLauncher);
      const readyFile = path.join(directory, `${journal.token}.ready`);
      const outputFile = path.join(directory, 'installation.log');
      try { fs.unlinkSync(readyFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      // The native launcher starts PowerShell with CREATE_BREAKAWAY_FROM_JOB
      // so a Windows job cannot terminate the update controller with Electron.
      // PowerShell still runs in normal -File mode; this process waits for its
      // ready marker before allowing the GUI process to quit.
      const child = spawnImpl(stagedLauncher, ['--launch-supervisor', executable, stagedScript, journalFile, journal.token], {
        windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
        env: process.env
      });
      let diagnosticOutput = '';
      child.stderr?.setEncoding?.('utf8');
      child.stderr?.on?.('data', chunk => { diagnosticOutput = (diagnosticOutput + chunk).slice(-4000); });
      // Keep the launcher open until the independent supervisor validates
      // the journal and parent process and creates the token-specific marker.
      await new Promise((resolve, reject) => {
        let settled = false;
        let timer;
        let timeout;
        const finish = error => {
          if (settled) return;
          settled = true;
          clearInterval(timer);
          clearTimeout(timeout);
          child.removeListener('error', onError);
          child.removeListener('exit', onExit);
          error ? reject(error) : resolve();
        };
        const checkReady = () => {
          if (fs.existsSync(readyFile)) finish();
        };
        const onError = error => finish(error);
        const onExit = code => {
          if (fs.existsSync(readyFile)) finish();
          else if (code !== 0) finish(new Error(`Update supervisor launcher failed (${code}). ${diagnosticOutput.trim()} See ${outputFile}. Application remains running.`));
        };
        child.once('error', onError);
        child.once('exit', onExit);
        timer = setInterval(checkReady, 50);
        timeout = setTimeout(() => {
          try { child.kill(); } catch { /* Process may already have exited. */ }
          finish(new Error(`Update supervisor did not become ready. See ${outputFile}. Application remains running.`));
        }, 15000);
        checkReady();
      });
      child.unref();
    },
    markHealthy(version) {
      try {
        const journal = read();
        if (!journal || !['prepared', 'installing', 'installed', 'awaiting-health', 'recovery-required', 'rolled-back'].includes(journal.status)) return;
        if (journal.status === 'rolled-back' && journal.currentVersion === version) {
          write({ ...journal, status: 'recovered', verifiedAt: new Date().toISOString() });
          return;
        }
        if (journal.targetVersion !== version) {
          logger.warn('Previous update did not reach the expected version; recovery journal retained', { runningVersion: version, expectedVersion: journal.targetVersion });
          return;
        }
        write({ ...journal, status: 'healthy', verifiedAt: new Date().toISOString() });
        logger.info('Updated application reached its ready screen', { version });
      } catch (error) { logger.error('Update recovery state could not be recorded', { error: error.message }); }
    }
  };
}

module.exports = { createUpdateRecovery };
