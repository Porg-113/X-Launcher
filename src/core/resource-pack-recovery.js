'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function readSelectedResourcePackNames(optionsPath) {
  if (!fs.existsSync(optionsPath)) return [];
  const content = fs.readFileSync(optionsPath, 'utf8');
  const raw = content.match(/^resourcePacks:(.*)$/mu)?.[1] || '';
  try {
    const entries = JSON.parse(raw);
    if (!Array.isArray(entries)) return [];
    return [...new Set(entries
      .filter((entry) => typeof entry === 'string' && entry.startsWith('file/'))
      .map((entry) => path.basename(entry.slice('file/'.length).replace(/\\/gu, '/')))
      .filter((name) => name && name !== '.' && name !== '..'))];
  } catch (_error) {
    return [];
  }
}

/** Restore only selected file packs missing from this game's resourcepacks folder. */
async function restoreSelectedResourcePacks({ gameDir, resourcepacksDir, fallbackDirs = [], validatePack }) {
  const targetDir = path.resolve(resourcepacksDir);
  const names = readSelectedResourcePackNames(path.join(gameDir, 'options.txt'));
  const sources = [...new Set(fallbackDirs
    .map((directory) => path.resolve(String(directory || '')))
    .filter((directory) => directory && directory !== targetDir))];
  const restored = [];
  const warnings = [];
  fs.mkdirSync(targetDir, { recursive: true });

  for (const name of names) {
    const targetPath = path.join(targetDir, name);
    if (fs.existsSync(targetPath)) continue;

    let recovered = false;
    for (const sourceDir of sources) {
      const sourcePath = path.join(sourceDir, name);
      if (!fs.existsSync(sourcePath)) continue;
      let temporaryPath = '';
      try {
        const stats = fs.lstatSync(sourcePath);
        if (stats.isSymbolicLink() || (!stats.isDirectory() && !stats.isFile())) continue;
        if (stats.isFile() && !name.toLowerCase().endsWith('.zip')) continue;
        temporaryPath = path.join(
          targetDir,
          `.x-launcher-restore-${crypto.randomBytes(8).toString('hex')}${stats.isFile() ? path.extname(name) : ''}`
        );
        if (stats.isDirectory()) fs.cpSync(sourcePath, temporaryPath, { recursive: true, errorOnExist: true });
        else fs.copyFileSync(sourcePath, temporaryPath, fs.constants.COPYFILE_EXCL);
        if (typeof validatePack === 'function') validatePack(temporaryPath);
        fs.renameSync(temporaryPath, targetPath);
        restored.push(name);
        recovered = true;
        break;
      } catch (error) {
        if (temporaryPath) {
          try { fs.rmSync(temporaryPath, { recursive: true, force: true }); } catch (_cleanupError) { /* best effort */ }
        }
        warnings.push(`${name}: ${error.message}`);
      }
    }
    if (!recovered && !sources.some((sourceDir) => fs.existsSync(path.join(sourceDir, name)))) {
      warnings.push(`${name}: ausgewähltes Paket wurde in keinem anderen Profilordner gefunden.`);
    }
  }

  return { restored, warnings };
}

module.exports = { readSelectedResourcePackNames, restoreSelectedResourcePacks };
