'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function writeUpdateMetadata(directory, version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) throw new Error('Invalid release version.');
  const name = `X-${version}.exe`;
  const installer = path.join(directory, name);
  const blockmap = `${installer}.blockmap`;
  if (!fs.statSync(installer).isFile() || !fs.statSync(blockmap).isFile()) throw new Error('Installer or blockmap missing.');
  const hash = crypto.createHash('sha512');
  const buffer = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(installer, 'r');
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, bytes));
  } finally { fs.closeSync(fd); }
  const sha512 = hash.digest('base64');
  const stat = fs.statSync(installer);
  const metadata = path.join(directory, 'latest.yml');
  const content = `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${stat.size}\npath: ${name}\nsha512: ${sha512}\nreleaseDate: '${stat.mtime.toISOString()}'\n`;
  const temporary = `${metadata}.tmp-${process.pid}`;
  try { fs.writeFileSync(temporary, content); fs.renameSync(temporary, metadata); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  return { installer, blockmap, metadata };
}

module.exports = { writeUpdateMetadata };
