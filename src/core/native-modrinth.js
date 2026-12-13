'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

module.exports = function createNativeModrinth(cacheDir, { exec = execFile } = {}) {
  const executable = path.join(__dirname, '../../assets/native', process.platform === 'win32' ? 'x-file-loader.exe' : 'x-file-loader')
    .replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
  let unavailable = false;
  const memory = new Map();
  async function cached(url) {
    const hit = memory.get(url);
    if (hit && hit.expiresAt > Date.now()) return hit.entry;
    try {
      const file = path.join(cacheDir, `${crypto.createHash('sha256').update(url).digest('hex')}.json`);
      const stat = await fs.promises.stat(file);
      const ttl = new URL(url).hostname === 'api.modrinth.com' ? 120000 : 7 * 86400000;
      if (Date.now() - stat.mtimeMs >= ttl || stat.size > 4 * 1024 * 1024) return null;
      const entry = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (entry.url !== url || typeof entry.data !== 'string' || typeof entry.type !== 'string') return null;
      memory.set(url, { entry, expiresAt: stat.mtimeMs + ttl });
      while (memory.size > 256) memory.delete(memory.keys().next().value);
      return entry;
    } catch { return null; }
  }
  return async function fetchBatch(urls, { signal, forceRefresh = false } = {}) {
    if (unavailable || process.env.X_LAUNCHER_DISABLE_NATIVE === '1' || signal?.aborted) return [];
    const requested = [...new Set(urls)].filter(raw => {
      try {
        const url = new URL(raw);
        return url.protocol === 'https:' && !url.username && !url.password && !url.port
          && (url.hostname === 'cdn.modrinth.com' || (url.hostname === 'api.modrinth.com' && url.pathname === '/v2/search'));
      } catch { return false; }
    }).slice(0, 24);
    if (!requested.length) return [];
    const hits = forceRefresh ? [] : (await Promise.all(requested.map(cached))).filter(Boolean);
    const missing = requested.filter(url => !hits.some(entry => entry.url === url));
    if (!missing.length || signal?.aborted) return hits;
    try {
      const output = exec === execFile
        ? JSON.stringify(await require('./native-background-service').request('modrinth', { urls: missing, cacheDir, forceRefresh }, 6500))
        : await new Promise((resolve, reject) => {
        const child = exec(executable, ['--modrinth-fetch'], {
          windowsHide: true, timeout: 6500, maxBuffer: 20 * 1024 * 1024,
          ...(signal ? { signal } : {})
        }, (error, stdout) => error ? reject(error) : resolve(stdout));
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify({ urls: missing, cacheDir, forceRefresh }));
      });
      const result = JSON.parse(output);
      return [...hits, ...(Array.isArray(result) ? result.filter(entry => missing.includes(entry.url)
        && typeof entry.data === 'string' && typeof entry.type === 'string') : [])];
    } catch (error) {
      if (error.code === 'ENOENT') unavailable = true;
      return hits; // Older installations keep using the existing network transport.
    }
  };
};
