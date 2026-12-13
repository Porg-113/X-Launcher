'use strict';

const fs = require('node:fs');
const path = require('node:path');

function parseStringList(rawValue) {
  const value = String(rawValue || '').trim();
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((entry) => String(entry || '')) : [];
  } catch (_error) {
    return [];
  }
}

function normalizeResourcePackOptionEntry(fileName) {
  const baseName = path.basename(String(fileName || '').trim());
  return baseName ? `file/${baseName}` : '';
}

function readNrcSelectedResourcePacks(gameDir) {
  const nrcPath = path.join(String(gameDir || '').trim(), 'optionsNRC.json');
  if (!gameDir || !fs.existsSync(nrcPath)) return [];
  try {
    const nrc = JSON.parse(fs.readFileSync(nrcPath, 'utf8'));
    const raw = nrc?._meta?.perVersion?.modern?.resourcePacks;
    const entries = typeof raw === 'string' ? parseStringList(raw) : Array.isArray(raw) ? raw : [];
    return entries.map((entry) => String(entry || '').replace(/\\/gu, '/'));
  } catch (_error) {
    return [];
  }
}

function removeUnwantedLegacyConsolePack(gameDir) {
  const optionsPath = path.join(String(gameDir || '').trim(), 'options.txt');
  if (!gameDir || !fs.existsSync(optionsPath)) return { changed: false };
  const original = fs.readFileSync(optionsPath, 'utf8');
  const pattern = /^resourcePacks:(.*)$/mu;
  const match = original.match(pattern);
  if (!match) return { changed: false };
  const entries = parseStringList(match[1]);
  const nextEntries = entries.filter((entry) => String(entry || '').replace(/\\/gu, '/') !== 'controlify:legacy_console');
  if (nextEntries.length === entries.length) return { changed: false };
  const next = original.replace(pattern, `resourcePacks:${JSON.stringify(nextEntries)}`);
  writeTextFileAtomic(optionsPath, next);
  return { changed: true };
}

function writeTextFileAtomic(filePath, content) {
  const temporaryPath = `${filePath}.x-launcher-${process.pid}-${Date.now()}.tmp`;
  const backupPath = `${temporaryPath}.bak`;
  fs.writeFileSync(temporaryPath, content, 'utf8');
  try {
    if (fs.existsSync(filePath)) fs.renameSync(filePath, backupPath);
    fs.renameSync(temporaryPath, filePath);
    if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);
  } catch (error) {
    try { fs.unlinkSync(temporaryPath); } catch (_cleanupError) { /* best effort */ }
    if (!fs.existsSync(filePath) && fs.existsSync(backupPath)) {
      try { fs.renameSync(backupPath, filePath); } catch (_restoreError) { /* preserve backup for recovery */ }
    }
    throw error;
  }
}

/** Preserve Minecraft's saved resource-pack selection and priority.
 * Remove missing files and duplicates without selecting other installed packs.
 */
function reconcileSelectedResourcePacks(gameDir, packFileNames, incompatiblePackNames = null) {
  const normalizedGameDir = String(gameDir || '').trim();
  if (!normalizedGameDir) return { changed: false, selected: [] };

  const optionsPath = path.join(normalizedGameDir, 'options.txt');
  const original = fs.existsSync(optionsPath) ? fs.readFileSync(optionsPath, 'utf8') : '';
  const pattern = /^resourcePacks:(.*)$/mu;
  const match = original.match(pattern);
  const entries = match ? parseStringList(match[1]) : [];
  const candidateNames = (Array.isArray(packFileNames) ? packFileNames : [])
    .map((name) => path.basename(String(name || '').trim()))
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }) || left.localeCompare(right));
  const installedNames = [];
  const installedNameKeys = new Set();
  for (const name of candidateNames) {
    if (installedNameKeys.has(name.toLowerCase())) continue;
    installedNameKeys.add(name.toLowerCase());
    installedNames.push(name);
  }
  const installedByLowerName = new Map(installedNames.map((name) => [name.toLowerCase(), name]));
  // Minecraft 26.3 keeps a per-version copy of its previous options in
  // optionsNRC.json. If its active list drops an installed pack on restart,
  // retain that user's saved selection instead of silently losing it.
  const selectedEntries = [...entries];
  const knownEntries = new Set(selectedEntries.map((entry) => String(entry || '').replace(/\\/gu, '/').toLowerCase()));
  for (const entry of readNrcSelectedResourcePacks(normalizedGameDir)) {
    if (entry.toLowerCase().startsWith('file/') && !knownEntries.has(entry.toLowerCase())) {
      selectedEntries.push(entry);
      knownEntries.add(entry.toLowerCase());
    }
  }
  const nextEntries = ['vanilla'];
  const seen = new Set(['vanilla']);
  for (const rawEntry of selectedEntries) {
    const entry = String(rawEntry || '').replace(/\\/gu, '/');
    if (!entry || entry.toLowerCase() === 'vanilla') continue;
    if (entry.toLowerCase().startsWith('file/')) {
      const installedName = installedByLowerName.get(path.posix.basename(entry.slice('file/'.length)).toLowerCase());
      if (!installedName) continue;
      const canonicalEntry = `file/${installedName}`;
      if (seen.has(canonicalEntry.toLowerCase())) continue;
      seen.add(canonicalEntry.toLowerCase());
      nextEntries.push(canonicalEntry);
      continue;
    }
    if (seen.has(entry.toLowerCase())) continue;
    seen.add(entry.toLowerCase());
    nextEntries.push(entry);
  }
  const optionLine = `resourcePacks:${JSON.stringify(nextEntries)}`;
  let next = match
    ? original.replace(pattern, () => optionLine)
    : `${original}${original && !/\r?\n$/u.test(original) ? '\n' : ''}${optionLine}\n`;
  if (Array.isArray(incompatiblePackNames)) {
    const incompatiblePattern = /^incompatibleResourcePacks:(.*)$/mu;
    const incompatibleMatch = next.match(incompatiblePattern);
    const previous = incompatibleMatch ? parseStringList(incompatibleMatch[1]) : [];
    const accepted = [...new Set([
      ...previous.filter((entry) => !entry.replace(/\\/gu, '/').startsWith('file/')),
      ...incompatiblePackNames.map(normalizeResourcePackOptionEntry)
        .filter((entry) => entry && seen.has(entry.toLowerCase()))
    ])];
    const line = `incompatibleResourcePacks:${JSON.stringify(accepted)}`;
    next = incompatibleMatch ? next.replace(incompatiblePattern, () => line)
      : `${next}${next && !/\r?\n$/u.test(next) ? '\n' : ''}${line}\n`;
  }
  if (next === original) return { changed: false, selected: nextEntries };
  fs.mkdirSync(normalizedGameDir, { recursive: true });
  writeTextFileAtomic(optionsPath, next);
  return { changed: next !== original, selected: nextEntries };
}

function updateListOption(content, optionName, oldEntry, newEntry) {
  const pattern = new RegExp(`^${optionName}:(.*)$`, 'm');
  const match = content.match(pattern);
  if (!match) return { content, selected: false };

  const entries = parseStringList(match[1]);
  const matchesOldEntry = (entry) => entry.replace(/\\/gu, '/').toLowerCase() === oldEntry.toLowerCase();
  const selected = entries.some(matchesOldEntry);
  if (!selected) return { content, selected: false };

  const nextEntries = entries
    .map((entry) => matchesOldEntry(entry) ? newEntry : entry)
    .filter(Boolean)
    .filter((entry, index, list) => list.indexOf(entry) === index);
  return {
    content: content.replace(pattern, () => `${optionName}:${JSON.stringify(nextEntries)}`),
    selected: true
  };
}

function migrateResourcePackSelection(gameDir, oldFileName, newFileName = '') {
  const optionsPath = path.join(gameDir, 'options.txt');

  const oldEntry = `file/${path.basename(String(oldFileName || ''))}`;
  const newEntry = newFileName ? `file/${path.basename(String(newFileName))}` : '';
  const original = fs.existsSync(optionsPath) ? fs.readFileSync(optionsPath, 'utf8') : '';
  let next = original;
  let selected = false;

  for (const optionName of ['resourcePacks', 'incompatibleResourcePacks']) {
    const result = updateListOption(next, optionName, oldEntry, newEntry);
    next = result.content;
    selected = selected || result.selected;
  }

  // Resource pack selection and priority live in this single options.txt line.
  // An interrupted pack update must not leave a truncated selection behind.
  if (next !== original) writeTextFileAtomic(optionsPath, next);
  const nrcChanged = migrateNrcResourcePackSelection(gameDir, oldEntry, newEntry);
  return { changed: next !== original || nrcChanged, selected: selected || nrcChanged };
}

function migrateNrcResourcePackSelection(gameDir, oldEntry, newEntry) {
  const filePath = path.join(gameDir, 'optionsNRC.json');
  if (!fs.existsSync(filePath)) return false;
  let options;
  try {
    options = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_error) {
    return false;
  }
  let changed = false;
  for (const savedOptions of Object.values(options?._meta?.perVersion || {})) {
    for (const key of ['resourcePacks', 'incompatibleResourcePacks']) {
      const raw = savedOptions?.[key];
      if (typeof raw !== 'string' && !Array.isArray(raw)) continue;
      const entries = typeof raw === 'string' ? parseStringList(raw) : raw;
      const matchesOldEntry = (entry) => String(entry).replace(/\\/gu, '/').toLowerCase() === oldEntry.toLowerCase();
      if (!entries.some(matchesOldEntry)) continue;
      const next = [...new Set(entries.map((entry) => matchesOldEntry(entry) ? newEntry : entry).filter(Boolean))];
      savedOptions[key] = typeof raw === 'string' ? JSON.stringify(next) : next;
      changed = true;
    }
  }
  if (changed) writeTextFileAtomic(filePath, `${JSON.stringify(options, null, 2)}\n`);
  return changed;
}

function migrateShaderPackSelection(gameDir, oldFileName, newFileName = '') {
  const iris = readIrisShaderSelection(gameDir);
  let irisChanged = false;
  let irisSelected = false;
  if (iris && iris.shaderPack.toLowerCase() === path.basename(String(oldFileName)).toLowerCase()) {
    irisSelected = true;
    const escapedName = path.basename(String(newFileName)).replace(/[\\\u0080-\uffff]/gu, (character) => (
      character === '\\' ? '\\\\' : `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
    ));
    let next = iris.content.replace(/^shaderPack\s*[:=].*$/mu, () => `shaderPack=${escapedName}`);
    if (!newFileName) next = next.replace(/^enableShaders\s*[:=].*$/mu, 'enableShaders=false');
    irisChanged = next !== iris.content;
    if (irisChanged) writeTextFileAtomic(iris.filePath, Buffer.from(next, 'latin1'));
  }
  const optionsPath = path.join(gameDir, 'optionsshaders.txt');
  if (!fs.existsSync(optionsPath)) return { changed: irisChanged, selected: irisSelected };

  const oldEntry = path.basename(String(oldFileName || ''));
  const newEntry = newFileName ? path.basename(String(newFileName)) : 'OFF';
  const pattern = /^shaderPack:(.*)$/m;
  const original = fs.readFileSync(optionsPath, 'utf8');
  const match = original.match(pattern);
  if (!match || String(match[1] || '').trim() !== oldEntry) {
    return { changed: irisChanged, selected: irisSelected };
  }

  const next = original.replace(pattern, `shaderPack:${newEntry}`);
  if (next !== original) fs.writeFileSync(optionsPath, next, 'utf8');
  return { changed: irisChanged || next !== original, selected: true };
}

function readIrisShaderSelection(gameDir) {
  const filePath = path.join(gameDir, 'config', 'iris.properties');
  if (!fs.existsSync(filePath)) return null;
  // Iris uses java.util.Properties with an InputStream (Latin-1 and Unicode escapes).
  const content = fs.readFileSync(filePath, 'latin1');
  const rawName = content.match(/^shaderPack\s*[:=]\s*(.*)$/mu)?.[1] || '';
  const shaderPack = rawName.replace(/\\u([0-9a-f]{4})|\\(.)/giu, (_match, unicode, character) => (
    unicode ? String.fromCharCode(parseInt(unicode, 16)) : character
  ));
  const enabled = content.match(/^enableShaders\s*[:=]\s*(.*)$/mu)?.[1]?.trim() !== 'false';
  return { filePath, content, shaderPack, enabled };
}

function migrateContentPackSelection(gameDir, projectType, oldFileName, newFileName = '') {
  if (!gameDir || !oldFileName || oldFileName === newFileName) {
    return { changed: false, selected: false };
  }
  return projectType === 'shader'
    ? migrateShaderPackSelection(gameDir, oldFileName, newFileName)
    : migrateResourcePackSelection(gameDir, oldFileName, newFileName);
}

// watchFile survives Minecraft's atomic replacements and also notices settings
// files created after startup (for example when Iris is first enabled).
function watchContentPackSelection(gameDir, onChange) {
  const settings = [
    ['options.txt', /^resourcePacks:.*$/mu],
    ['optionsshaders.txt', /^shaderPack:.*$/mu],
    [path.join('config', 'iris.properties'), /^(?:shaderPack|enableShaders)\s*[:=].*$/gmu]
  ];
  const listeners = [];
  for (const [relativePath, pattern] of settings) {
    const filePath = path.resolve(gameDir, relativePath);
    const readSelection = () => {
      try {
        return (fs.readFileSync(filePath, 'latin1').match(pattern) || []).join('\n');
      } catch (_error) {
        return null;
      }
    };
    let previous = readSelection();
    const listener = () => {
      const next = readSelection();
      if (next === previous) return;
      previous = next;
      onChange(filePath);
    };
    fs.watchFile(filePath, { persistent: false, interval: 200 }, listener);
    listeners.push([filePath, listener]);
  }
  return {
    close() {
      for (const [filePath, listener] of listeners) fs.unwatchFile(filePath, listener);
    }
  };
}

function isContentPackSelected(gameDir, projectType, fileName) {
  const normalizedFileName = path.basename(String(fileName || '')).toLowerCase();
  if (!gameDir || !normalizedFileName) return false;

  try {
    if (projectType === 'shader') {
      const iris = readIrisShaderSelection(gameDir);
      if (iris) return iris.enabled && iris.shaderPack.toLowerCase() === normalizedFileName;
      const optionsPath = path.join(gameDir, 'optionsshaders.txt');
      if (!fs.existsSync(optionsPath)) return false;
      const selected = fs.readFileSync(optionsPath, 'utf8').match(/^shaderPack:(.*)$/mu)?.[1]?.trim() || '';
      return selected.toLowerCase() === normalizedFileName;
    }

    const optionsPath = path.join(gameDir, 'options.txt');
    if (!fs.existsSync(optionsPath)) return false;
    const rawList = fs.readFileSync(optionsPath, 'utf8').match(/^resourcePacks:(.*)$/mu)?.[1] || '';
    const selectedEntry = `file/${normalizedFileName}`;
    return parseStringList(rawList).some((entry) => String(entry || '').replace(/\\/gu, '/').toLowerCase() === selectedEntry);
  } catch (_error) {
    // If the options file cannot be read, fail closed while Minecraft runs.
    return true;
  }
}

module.exports = {
  watchContentPackSelection,
  isContentPackSelected,
  migrateContentPackSelection,
  migrateResourcePackSelection,
  migrateShaderPackSelection,
  normalizeResourcePackOptionEntry,
  reconcileSelectedResourcePacks,
  parseStringList,
  removeUnwantedLegacyConsolePack
};
