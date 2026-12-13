'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
module.exports = function record(file, version, update) {
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const directory = path.join(__dirname, 'build/proofs');
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, `${sha256}.json`);
  const previous = fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : {};
  const result = { ...previous, ...update, version, sha256, validatedAt: new Date().toISOString() };
  fs.writeFileSync(target, JSON.stringify(result, null, 2) + '\n');
  return result;
};
