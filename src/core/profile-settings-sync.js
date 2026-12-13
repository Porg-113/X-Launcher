'use strict';

const fs = require('node:fs');
const path = require('node:path');
const OPTION_FILES = ['options.txt', 'optionsof.txt', 'optionsshaders.txt'];
const optionKey = (line) => line.match(/^([^:#=]+)[:=]/u)?.[1]?.trim();

function regularFile(file, fsModule) {
  try { return fsModule.lstatSync(file).isFile(); } catch { return false; }
}

function writeChanged(source, target, fsModule) {
  if (!regularFile(source, fsModule)) return 0;
  if (fsModule.existsSync(path.dirname(target)) && !fsModule.lstatSync(path.dirname(target)).isDirectory()) return 0;
  if (fsModule.existsSync(target) && !regularFile(target, fsModule)) return 0;
  const data = fsModule.readFileSync(source);
  if (regularFile(target, fsModule) && data.equals(fsModule.readFileSync(target))) return 0;
  fsModule.mkdirSync(path.dirname(target), { recursive: true });
  fsModule.copyFileSync(source, target);
  return 1;
}

function inheritOptions(source, target, fsModule) {
  if (!regularFile(source, fsModule)) return 0;
  if (fsModule.existsSync(target) && !regularFile(target, fsModule)) return 0;
  const defaults = fsModule.readFileSync(source, 'utf8');
  const previous = regularFile(target, fsModule) ? fsModule.readFileSync(target, 'utf8') : '';
  const keys = new Set(defaults.split(/\r?\n/u).map(optionKey).filter(Boolean));
  // Keep options introduced by a profile's Minecraft/mod version, but default values win.
  const extra = previous.split(/\r?\n/u).filter(line => optionKey(line) && !keys.has(optionKey(line)));
  const next = defaults.replace(/\s*$/u, '') + '\n' + (extra.length ? extra.join('\n') + '\n' : '');
  if (next === previous) return 0;
  fsModule.mkdirSync(path.dirname(target), { recursive: true });
  fsModule.writeFileSync(target, next, 'utf8');
  return keys.size;
}

function inheritConfig(source, target, fsModule, skippedNames = new Set()) {
  try {
    if (!fsModule.lstatSync(source).isDirectory()) return 0;
    if (fsModule.existsSync(target) && !fsModule.lstatSync(target).isDirectory()) return 0;
  } catch { return 0; }
  let copied = 0;
  for (const entry of fsModule.readdirSync(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || skippedNames.has(entry.name.toLowerCase())) continue;
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) copied += inheritConfig(from, to, fsModule);
    else if (entry.isFile()) copied += writeChanged(from, to, fsModule);
  }
  return copied;
}

function synchronizeProfileSettings({ standardGameDir, profileGameDir, standardModsDir, profileModsDir, fsModule = fs } = {}) {
  if (!standardGameDir || !profileGameDir) return { optionLines: 0, configFiles: 0 };
  const source = path.resolve(standardGameDir), target = path.resolve(profileGameDir);
  const comparable = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (comparable(source) === comparable(target)) return { optionLines: 0, configFiles: 0 };
  if (fsModule.existsSync(target) && !fsModule.lstatSync(target).isDirectory()) return { optionLines: 0, configFiles: 0 };
  let optionLines = 0;
  for (const name of OPTION_FILES) optionLines += inheritOptions(path.join(source, name), path.join(target, name), fsModule);
  const targetConfig = path.join(target, 'config');
  const hasControlifySettings = fsModule.existsSync(path.join(targetConfig, 'controlify'))
    || fsModule.existsSync(path.join(targetConfig, 'controlify.json'))
    || fsModule.existsSync(path.join(target, '.x-launcher-controlify'));
  const generatedControlifyFiles = hasControlifySettings ? new Set(['controlify', 'controlify.json', 'controlify.json.backup']) : new Set();
  let configFiles = inheritConfig(path.join(source, 'config'), targetConfig, fsModule, generatedControlifyFiles);
  const sourceClient = path.resolve(standardModsDir || path.join(source, 'mods'), 'settings.txt');
  const targetClient = path.resolve(profileModsDir || path.join(target, 'mods'), 'settings.txt');
  if (comparable(sourceClient) !== comparable(targetClient)) configFiles += writeChanged(sourceClient, targetClient, fsModule);
  return { optionLines, configFiles };
}

module.exports = { synchronizeProfileSettings };
