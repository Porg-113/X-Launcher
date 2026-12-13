'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const executable = path.join(__dirname, '..', '..', 'assets', 'native',
  process.platform === 'win32' ? 'x-file-loader.exe' : 'x-file-loader')
  .replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const cache = new Map();
let cacheBytes = 0;
let unavailable = false;
let queue = Promise.resolve();
let diskCachePath = '';
let cacheWorker = null;
let nextWorkerRequest = 0;
const workerRequests = new Map();

function runCacheWorker(command, files) {
  if (!cacheWorker) {
    const { Worker } = require('node:worker_threads');
    cacheWorker = new Worker(path.join(__dirname, 'archive-cache-worker.js'));
    cacheWorker.on('message', message => {
      const request = workerRequests.get(message.id);
      workerRequests.delete(message.id);
      if (message.error) request?.reject(new Error(message.error));
      else request?.resolve(message.result);
      if (!workerRequests.size) cacheWorker?.unref();
    });
    cacheWorker.on('error', error => {
      for (const request of workerRequests.values()) request.reject(error);
      workerRequests.clear();
      cacheWorker = null;
    });
  }
  cacheWorker.ref();
  return new Promise((resolve, reject) => {
    const id = ++nextWorkerRequest;
    workerRequests.set(id, { resolve, reject });
    cacheWorker.postMessage({ id, command, files, file: diskCachePath });
  });
}

function configureCache(directory) {
  diskCachePath = directory ? path.join(directory, 'archive-metadata-v2.json') : '';
}

async function restoreCache(requested) {
  if (!diskCachePath || !requested.length) return;
  try {
    const missing = requested.filter(file => !cache.has(file));
    for (let offset = 0; offset < missing.length; offset += 8) {
      const entries = await runCacheWorker('read', missing.slice(offset, offset + 8));
      for (const entry of entries) {
        if (entry.stamp !== signature(entry.path)) continue;
        put(entry.path, entry.stamp, new Map(entry.entries.map(([name, data]) => [name, Buffer.from(data, 'base64')])));
      }
      await new Promise(resolve => setImmediate(resolve));
    }
  } catch { /* Missing or interrupted caches are rebuilt from archives. */ }
}

async function persistCache() {
  if (!diskCachePath) return;
  try {
    await runCacheWorker('write', [...cache].map(([file, entry]) => ({
      path: file, stamp: entry.stamp, entries: [...entry.entries]
    })));
  } catch { /* Disposable caches are rebuilt when the worker is unavailable. */ }
}

function signature(file) {
  try {
    const stat = fs.statSync(file, { bigint: true });
    return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch { return ''; }
}

function put(file, stamp, entries) {
  const size = [...entries.values()].reduce((sum, data) => sum + data.length, 0);
  if (size > MAX_CACHE_BYTES) return;
  const old = cache.get(file);
  if (old) cacheBytes -= old.size;
  cache.delete(file);
  while (cache.size && cacheBytes + size > MAX_CACHE_BYTES) {
    const key = cache.keys().next().value;
    cacheBytes -= cache.get(key).size;
    cache.delete(key);
  }
  cache.set(file, { stamp, entries, size });
  cacheBytes += size;
}

function getEntries(file) {
  if (typeof file !== 'string') return undefined;
  const key = path.resolve(file);
  const cached = cache.get(key);
  if (!cached) return undefined;
  if (cached.stamp !== signature(key)) {
    cacheBytes -= cached.size;
    cache.delete(key);
    return undefined;
  }
  return cached.entries;
}

function getEntry(file, entry) {
  return getEntries(file)?.get(entry);
}

async function load(files) {
  if (unavailable || process.env.X_LAUNCHER_DISABLE_NATIVE === '1') return;
  const paths = [...new Set(files.filter((file) => typeof file === 'string').map((file) => path.resolve(file)))];
  await restoreCache(paths);
  const pending = paths
    .map((file) => ({ file, stamp: signature(file) }))
    .filter(({ file, stamp }) => stamp && cache.get(file)?.stamp !== stamp);
  for (let offset = 0; offset < pending.length; offset += 64) {
    const batch = pending.slice(offset, offset + 64);
    try {
      const output = await new Promise((resolve, reject) => {
        const child = execFile(executable, [], { windowsHide: true, timeout: 15000,
          maxBuffer: 128 * 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout));
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify(batch.map(({ file }) => file)));
      });
      const expected = new Map(batch.map(({ file, stamp }) => [file, stamp]));
      for (const result of JSON.parse(output)) {
        const stamp = expected.get(result.path);
        if (!stamp || signature(result.path) !== stamp) continue;
        const entries = new Map(Object.entries(result.entries).map(([name, data]) => [name, Buffer.from(data, 'base64')]));
        put(result.path, stamp, entries);
      }
    } catch (error) {
      if (error.code === 'ENOENT') unavailable = true;
      // Existing JavaScript readers handle missing helpers and invalid archives.
      return;
    }
  }
  if (pending.length && cache.size) await persistCache();
}

function primeArchives(files) {
  const work = queue.then(() => load(files));
  queue = work.catch(() => {});
  return queue;
}

async function primeArchivesWithin(files, budgetMs = 750) {
  let timer;
  try {
    await Promise.race([
      primeArchives(files).catch(() => {}),
      new Promise(resolve => { timer = setTimeout(resolve, budgetMs); })
    ]);
  } finally { clearTimeout(timer); }
}

async function planModRepair(nodes, { timeout = 5000 } = {}) {
  const { fallbackPlan } = require('./mod-repair-plan');
  const expected = fallbackPlan(nodes);
  if (process.env.X_LAUNCHER_DISABLE_NATIVE === '1' || !Object.keys(expected.disabled).length) return expected;
  try {
    const output = await new Promise((resolve, reject) => {
      const child = execFile(executable, ['--plan-mod-repair'], {
        windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024
      }, (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(nodes));
    });
    const result = JSON.parse(output);
    // Validate native output before allowing it to select filesystem changes.
    const keys = Object.keys(expected.disabled).sort();
    if (JSON.stringify(Object.keys(result.disabled).sort()) === JSON.stringify(keys)
      && JSON.stringify(result.blocked) === JSON.stringify(expected.blocked)) return result;
  } catch { /* The JavaScript planner supports older installations. */ }
  return expected;
}

async function selectBundleVariants(source, target, keep) {
  const output = await new Promise((resolve, reject) => {
    const child = execFile(executable, ['--select-bundle-variants'], {
      windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ source, target, keep }));
  });
  return JSON.parse(output);
}

module.exports = { primeArchives, primeArchivesWithin, getEntry, getEntries, configureCache, planModRepair, selectBundleVariants };
