'use strict';

// Keep Node's transport, with Chromium's system DNS/proxy handling as a fallback.
function createModrinthNetwork({ fetch, fallbackFetch }) {
  return async (url, options = {}) => {
    try {
      return await fetch(url, options);
    } catch (error) {
      const host = new URL(url).hostname;
      if (options.signal?.aborted || error.name === 'AbortError'
        || !['api.modrinth.com', 'cdn.modrinth.com'].includes(host)) throw error;
      return fallbackFetch(url, options);
    }
  };
}

function createModrinthIconCache({ fetch, maxEntries = 128, timeoutMs = 8000 }) {
  const cache = new Map();
  return async function readIcon(source) {
    const url = new URL(String(source));
    if (url.protocol !== 'https:' || url.hostname !== 'cdn.modrinth.com' || url.username || url.password || url.port) {
      throw new Error('Invalid Modrinth icon URL.');
    }
    const key = url.href;
    if (cache.has(key)) return cache.get(key);
    const promise = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(key, { signal: controller.signal, redirect: 'error' });
        if (!response.ok) throw new Error(`Icon HTTP ${response.status}`);
        const type = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'image/avif'].includes(type)) {
          throw new Error('Invalid icon content type.');
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 512 * 1024) {
            controller.abort();
            throw new Error('Icon too large.');
          }
          chunks.push(Buffer.from(chunk));
        }
        return `data:${type};base64,${Buffer.concat(chunks).toString('base64')}`;
      } finally {
        clearTimeout(timer);
      }
    })();
    cache.set(key, promise);
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
    try { return await promise; }
    catch (error) {
      if (cache.get(key) === promise) cache.delete(key);
      throw error;
    }
  };
}

module.exports = { createModrinthNetwork, createModrinthIconCache };
