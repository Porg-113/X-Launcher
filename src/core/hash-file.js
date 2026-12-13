'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

module.exports = function hashFile(filePath, algorithm = 'sha1', fsModule = fs) {
  const hash = crypto.createHash(algorithm);
  if (!fsModule.openSync || !fsModule.readSync || !fsModule.closeSync) {
    return hash.update(fsModule.readFileSync(filePath)).digest('hex');
  }
  const fd = fsModule.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let count;
    while ((count = fsModule.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(chunk.subarray(0, count));
    }
    return hash.digest('hex');
  } finally {
    fsModule.closeSync(fd);
  }
};
