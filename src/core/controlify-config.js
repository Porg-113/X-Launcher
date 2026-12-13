'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function readCurrentSchemaConstant(classFile) {
  if (!Buffer.isBuffer(classFile)) return null;
  try {
    if (classFile.readUInt32BE(0) !== 0xcafebabe) return null;
    const constants = new Array(classFile.readUInt16BE(8));
    let offset = 10;
    const u16 = () => { const value = classFile.readUInt16BE(offset); offset += 2; return value; };
    const u32 = () => { const value = classFile.readUInt32BE(offset); offset += 4; return value; };
    for (let index = 1; index < constants.length; index += 1) {
      const tag = classFile.readUInt8(offset++);
      if (tag === 1) {
        const length = u16();
        constants[index] = classFile.toString('utf8', offset, offset + length);
        offset += length;
      } else if (tag === 3) {
        constants[index] = u32();
      } else if (tag === 5 || tag === 6) {
        offset += 8;
        index += 1;
      } else if ([4, 9, 10, 11, 12, 17, 18].includes(tag)) {
        offset += 4;
      } else if ([7, 8, 16, 19, 20].includes(tag)) {
        offset += 2;
      } else if (tag === 15) {
        offset += 3;
      } else {
        return null;
      }
    }
    offset += 6;
    const interfaces = u16();
    offset += 2 * interfaces;
    const fields = u16();
    for (let index = 0; index < fields; index += 1) {
      const access = u16();
      const name = constants[u16()];
      const type = constants[u16()];
      const attributes = u16();
      for (let attribute = 0; attribute < attributes; attribute += 1) {
        const attributeName = constants[u16()];
        const length = u32();
        if ((access & 0x0018) === 0x0018 && name === 'CURRENT_VERSION' && type === 'I'
            && attributeName === 'ConstantValue' && length === 2) {
          const schema = constants[classFile.readUInt16BE(offset)];
          return Number.isSafeInteger(schema) && schema > 2 && schema < 10000 ? schema : null;
        }
        offset += length;
      }
    }
  } catch (_error) { /* Unsupported or damaged class file. */ }
  return null;
}

function findControlifySchema(jarPath, readZipEntry) {
  for (const packageName of ['dev/isxander/controlify/impl', 'dev/isxander/controlify']) {
    const bytes = readZipEntry(jarPath, `${packageName}/config/dto/dfu/ControlifyDataFixer.class`);
    const schema = readCurrentSchemaConstant(bytes);
    if (schema !== null) return schema;
  }
  return null;
}

function directoryExists(directory) {
  try {
    if (!fs.lstatSync(directory).isDirectory()) throw new Error(`Not a regular directory: ${directory}`);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function splitSettings(directory) {
  if (!directoryExists(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isFile() || !/^(?:controlify|profile-\d+)\.json$/u.test(entry.name)) return [];
    try {
      const schema = JSON.parse(fs.readFileSync(path.join(directory, entry.name), 'utf8')).schema_version;
      return Number.isSafeInteger(schema) && schema > 2 ? [{ name: entry.name, schema }] : [];
    } catch (_error) { return []; }
  });
}

function prepareControlifyConfig(gameDir, targetSchema) {
  if (!Number.isSafeInteger(targetSchema) || targetSchema <= 2) return { changed: false };
  const gameRoot = path.resolve(gameDir);
  const configRoot = path.join(gameRoot, 'config');
  const active = path.join(configRoot, 'controlify');
  const snapshots = path.join(gameRoot, '.x-launcher-controlify');
  const target = path.join(snapshots, `schema-${targetSchema}`);
  directoryExists(gameRoot);
  directoryExists(configRoot);
  directoryExists(snapshots);
  const settings = splitSettings(active);
  const currentSchema = Math.max(0, ...settings.map(entry => entry.schema));
  const hasSavedTarget = directoryExists(target);
  if (currentSchema === targetSchema || (!hasSavedTarget && currentSchema <= targetSchema)) return { changed: false };

  fs.mkdirSync(snapshots, { recursive: true });
  fs.mkdirSync(configRoot, { recursive: true });
  let archived = '';
  if (directoryExists(active)) {
    const slot = path.join(snapshots, `schema-${currentSchema || 'unknown'}`);
    archived = directoryExists(slot) ? `${slot}-${randomUUID()}` : slot;
    fs.renameSync(active, archived);
  }
  try {
    if (hasSavedTarget) {
      fs.renameSync(target, active);
    } else if (archived) {
      // An older profile may still sit next to a newer shared config. Keep
      // compatible profiles available and let Controlify create missing defaults.
      fs.mkdirSync(active);
      for (const entry of settings.filter(setting => setting.schema <= targetSchema)) {
        fs.copyFileSync(path.join(archived, entry.name), path.join(active, entry.name), fs.constants.COPYFILE_EXCL);
      }
    }
  } catch (error) {
    if (archived) {
      if (directoryExists(active)) fs.renameSync(active, path.join(snapshots, `interrupted-${randomUUID()}`));
      fs.renameSync(archived, active);
    }
    throw error;
  }
  return { changed: true, currentSchema, targetSchema, archived, restored: hasSavedTarget };
}

module.exports = { findControlifySchema, prepareControlifyConfig };
