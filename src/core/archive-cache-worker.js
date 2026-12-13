'use strict';

const { parentPort } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
let currentPath = '', records = new Map();

function open(file) {
  if (file === currentPath) return;
  currentPath = file;
  records = new Map();
  try {
    if (fs.statSync(file).size > 48 * 1024 * 1024) return;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.version === 2 && Array.isArray(saved.files)) records = new Map(saved.files.map(entry => [entry.path, entry]));
  } catch { /* Rebuild missing or interrupted caches. */ }
}

parentPort.on('message', async ({ id, file, command, files }) => {
  try {
    try {
      const nativeFiles = command === 'write' ? files.map(entry => ({ ...entry,
        entries: entry.entries.map(([name, data]) => [name, Buffer.from(data).toString('base64')]) })) : files;
      const result = await require('./native-background-service').request('archive-cache', { file, operation: command, files: nativeFiles });
      parentPort.postMessage({ id, result });
      return;
    } catch { /* Keep the existing worker fallback for older native helpers. */ }
    open(file);
    if (command === 'read') {
      parentPort.postMessage({ id, result: files.map(file => records.get(file)).filter(Boolean) });
      return;
    }
    for (const entry of files) {
      records.delete(entry.path);
      records.set(entry.path, { path: entry.path, stamp: entry.stamp,
        entries: entry.entries.map(([name, data]) => [name, Buffer.from(data).toString('base64')]) });
    }
    const saved = [];
    let size = 0;
    for (const entry of [...records.values()].reverse()) {
      const bytes = Buffer.byteLength(JSON.stringify(entry));
      if (size + bytes > 44 * 1024 * 1024) continue;
      size += bytes;
      saved.push(entry);
    }
    saved.reverse();
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify({ version: 2, files: saved }));
      fs.renameSync(temporary, file);
      records = new Map(saved.map(entry => [entry.path, entry]));
    } finally {
      try { fs.unlinkSync(temporary); } catch { /* Renamed successfully. */ }
    }
    parentPort.postMessage({ id, result: true });
  } catch (error) { parentPort.postMessage({ id, error: error.message }); }
});
