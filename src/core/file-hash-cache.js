'use strict';
const fs = require('node:fs');
const path = require('node:path');
const hashSync = require('./hash-file');
const hashAsync = require('./hash-file-async');

module.exports = function createFileHashCache({ maxEntries = 512 } = {}) {
  const entries = new Map();
  const pending = new Map();
  const stamp = file => {
    const stat = fs.statSync(file, { bigint: true });
    return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`;
  };
  const save = (file, signature, hash) => {
    if (stamp(file) !== signature) throw new Error('File changed during checksum verification');
    entries.delete(file);
    entries.set(file, { signature, hash });
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    return hash;
  };
  return {
    readSync(file) {
      file = path.resolve(file);
      const signature = stamp(file), cached = entries.get(file);
      if (cached?.signature === signature) return cached.hash;
      return save(file, signature, hashSync(file, 'sha1'));
    },
    async read(file) {
      file = path.resolve(file);
      const signature = stamp(file), cached = entries.get(file);
      if (cached?.signature === signature) return cached.hash;
      const key = `${file}:${signature}`;
      if (pending.has(key)) return pending.get(key);
      const request = hashAsync(file).then(hash => save(file, signature, hash)).finally(() => pending.delete(key));
      pending.set(key, request);
      return request;
    }
  };
};
