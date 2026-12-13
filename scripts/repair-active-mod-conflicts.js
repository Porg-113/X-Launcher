'use strict';

// Uses the same repair transaction as Play, without starting Electron or reading
// account credentials. Explicit arguments keep repairs scoped to one profile.
const fs = require('node:fs');
const path = require('node:path');
const createModsEngine = require('../src/core/mods-engine');

async function main() {
  const [profile, minecraftVersion] = process.argv.slice(2);
  if (!profile || !/^\d+(?:\.\d+)+(?:[-.a-z0-9]*)?$/i.test(minecraftVersion || '')) {
    throw new Error('Usage: node scripts/repair-active-mod-conflicts.js <profile-directory> <minecraft-version>');
  }
  const directory = fs.realpathSync(profile);
  const stateFile = path.join(directory, 'mods-state.json');
  if (!fs.existsSync(stateFile)) throw new Error('The selected profile has no mods-state.json');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  if (state.activeSync?.minecraftVersion !== minecraftVersion) throw new Error('Profile version differs from requested version');
  const backup = `${stateFile}.before-bundle-repair-${Date.now()}.bak`;
  fs.copyFileSync(stateFile, backup, fs.constants.COPYFILE_EXCL);
  const context = { type: 'pack', versionId: `fabric-${minecraftVersion}`, minecraftVersion, loader: 'fabric',
    modsDir: path.join(directory, 'mods'), libraryDir: path.join(directory, 'mods-library'), stateFile };
  const engine = createModsEngine({ configDir: directory, fetchImpl: require('node-fetch'),
    getActiveModContext: () => context,
    knownFabricModProjectIds: { silicon_bundle: 'MdNZOBlg', silicon: 'MdNZOBlg' },
    logger: { info: (message, details) => console.log(message, details || ''), warn: (message, details) => console.warn(message, details || '') }
  });
  const result = await engine.repairModConflictsForLaunch(context.versionId);
  console.log(JSON.stringify({ ...result, stateBackup: backup }));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
