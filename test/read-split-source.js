const fs = require('node:fs');
const path = require('node:path');

module.exports = function readSplitSource(entryPath) {
  const entry = fs.readFileSync(entryPath, 'utf8');
  const match = entry.match(/const sourceParts = (\[[^;]+\])/s)
    || entry.match(/const parts = (\[[^;]+\])/s);
  if (!match) return entry;
  const names = JSON.parse(match[1]);
  const relativeDirectory = entry.match(/path\.join\(__dirname, '([^']+)'/)?.[1]
    || entry.match(/new URL\('([^']+\/)', document\.currentScript\.src\)/)?.[1];
  if (!relativeDirectory) return entry;
  return names.map((name) => fs.readFileSync(path.join(path.dirname(entryPath), relativeDirectory, name), 'utf8')).join('').replace(/\r\n/g, '\n');
};
