'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createModrinthIconCache } = require('./modrinth-network');

module.exports = function createModrinthIconStore({ directory, fetch }) {
  const memory = new Map();
  const pending = new Map();
  const diskReads = new Map();
  const download = createModrinthIconCache({ fetch });
  function filename(url) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'cdn.modrinth.com'
      || parsed.username || parsed.password || parsed.port) throw new Error('Invalid Modrinth icon URL.');
    return path.join(directory, `${crypto.createHash('sha256').update(url).digest('hex')}.json`);
  }
  function remember(url, source) {
    memory.delete(url);
    memory.set(url, source);
    while (memory.size > 256) memory.delete(memory.keys().next().value);
    return source;
  }
  async function cached(url) {
    if (memory.has(url)) return memory.get(url);
    if (diskReads.has(url)) return diskReads.get(url);
    const file = filename(url);
    const read = (async () => {
      try {
        const stat = await fs.promises.stat(file);
        if (stat.size > 750 * 1024) return '';
        const record = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        if (record.url !== url || !/^image\/(png|jpeg|webp|gif|svg\+xml|avif)$/.test(record.type)
          || typeof record.data !== 'string' || record.data.length > 700 * 1024) return '';
        // Content-addressed CDN icons can be reused immediately while offline.
        return remember(url, `data:${record.type};base64,${record.data}`);
      } catch { return ''; }
    })();
    diskReads.set(url, read);
    try { return await read; } finally { diskReads.delete(url); }
  }
  async function persist(url, source) {
    const match = source.match(/^data:(image\/[^;]+);base64,(.*)$/s);
    if (!match) return;
    const file = filename(url);
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      await fs.promises.mkdir(directory, { recursive: true });
      await fs.promises.writeFile(temporary, JSON.stringify({ url, type: match[1], data: match[2] }));
      await fs.promises.rename(temporary, file);
    } catch { await fs.promises.unlink(temporary).catch(() => {}); }
  }
  async function read(url) {
    const hit = await cached(url);
    if (hit) return hit;
    if (pending.has(url)) return pending.get(url);
    const work = download(url).then(source => {
      remember(url, source);
      void persist(url, source);
      return source;
    });
    pending.set(url, work);
    try { return await work; } finally { pending.delete(url); }
  }
  read.cached = cached;
  return read;
};
