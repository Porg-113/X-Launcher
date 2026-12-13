'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');

module.exports = async function hashFileAsync(file, algorithm = 'sha1') {
  const hash = crypto.createHash(algorithm);
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 256 * 1024 })) hash.update(chunk);
  return hash.digest('hex');
};
