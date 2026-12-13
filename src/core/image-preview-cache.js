'use strict';

const fs = require('node:fs');
const path = require('node:path');

function createImagePreviewCache({ fsModule = fs, maxBytes = 8 * 1024 * 1024 } = {}) {
  const entries = new Map();
  let bytes = 0;
  return function readPreview(filePath) {
    const key = path.resolve(filePath);
    const stat = fsModule.statSync(key, { bigint: true });
    const stamp = `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    const previous = entries.get(key);
    if (previous?.stamp === stamp) {
      entries.delete(key);
      entries.set(key, previous);
      return previous.url;
    }
    const url = `data:image/png;base64,${fsModule.readFileSync(key).toString('base64')}`;
    if (previous) { bytes -= previous.bytes; entries.delete(key); }
    const size = url.length * 2;
    if (size <= maxBytes) {
      while (entries.size && bytes + size > maxBytes) {
        const oldest = entries.keys().next().value;
        bytes -= entries.get(oldest).bytes;
        entries.delete(oldest);
      }
      entries.set(key, { stamp, url, bytes: size });
      bytes += size;
    }
    return url;
  };
}

module.exports = createImagePreviewCache;
