'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const root = path.join(__dirname, '..');

async function benchmark() {
  const directory = process.argv[2] || path.join(process.env.APPDATA, '.minecraft', 'mods');
  const files = fs.readdirSync(directory).filter((name) => /\.jar$/i.test(name)).map((name) => path.join(directory, name));
  if (!files.length) throw new Error('No JAR files found');
  const source = fs.readFileSync(path.join(root, 'src/main.parts/part-03.jsfrag'), 'utf8');
  const start = source.indexOf('function readZipTextEntry(');
  const end = source.indexOf('\nfunction getZipCentralDirectoryEntriesFromBuffer', start);
  const legacyReader = vm.runInNewContext(`(${source.slice(start, end).trim()})`, {
    fs, zlib, Buffer, nativeFileLoader: { getEntry: () => undefined }, readZipEntry: () => undefined
  });
  const legacyStart = performance.now();
  const expected = files.map((file) => legacyReader(file, 'fabric.mod.json'));
  const legacyMs = performance.now() - legacyStart;
  const { readZipEntry } = require('../src/core/zip-entry-reader');
  const seekStart = performance.now();
  let targetedBytes = 0;
  const originalRead = fs.readSync;
  fs.readSync = (...args) => { const count = originalRead(...args); targetedBytes += count; return count; };
  try {
    files.forEach((file, index) => {
      assert.equal(readZipEntry(file, 'fabric.mod.json')?.toString('utf8') || '', expected[index]);
    });
  } finally { fs.readSync = originalRead; }
  const seekMs = performance.now() - seekStart;
  const loader = require('../src/core/native-file-loader');
  loader.configureCache(path.join(process.env.APPDATA || require('node:os').homedir(), '.minecraft-launcher', 'cache'));
  const nativeStart = performance.now();
  await loader.primeArchives(files);
  let hits = 0;
  files.forEach((file, index) => {
    const entry = loader.getEntry(file, 'fabric.mod.json');
    if (entry !== undefined) { assert.equal(entry.toString('utf8'), expected[index]); hits++; }
    else assert.equal(expected[index], '', `Native miss: ${file}`);
  });
  const nativeMs = performance.now() - nativeStart;
  const warmStart = performance.now();
  await loader.primeArchives(files);
  files.forEach((file) => loader.getEntry(file, 'fabric.mod.json'));
  const warmMs = performance.now() - warmStart;
  console.log(JSON.stringify({ files: files.length, nativeHits: hits,
    jarMiB: +(files.reduce((sum, file) => sum + fs.statSync(file).size, 0) / 1024 ** 2).toFixed(1),
    targetedReadMiB: +(targetedBytes / 1024 ** 2).toFixed(1),
    legacyMs: +legacyMs.toFixed(1), targetedReadMs: +seekMs.toFixed(1), nativeLoadMs: +nativeMs.toFixed(1),
    nativeMemoryCacheMs: +warmMs.toFixed(1) }, null, 2));
}

benchmark().catch((error) => { console.error(error); process.exitCode = 1; });
