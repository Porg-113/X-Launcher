'use strict';

const fs = require('node:fs');
const path = require('node:path');

async function copyWithProgress(entries, onProgress = () => {}) {
  const files = [], directories = [];
  const scan = async (from, to) => {
    const stat = await fs.promises.lstat(from);
    if (stat.isDirectory()) {
      directories.push(to);
      for (const name of await fs.promises.readdir(from)) await scan(path.join(from, name), path.join(to, name));
    } else files.push({ from, to, size: Math.max(1, stat.size) });
  };
  for (const [from, to] of entries) await scan(from, to);
  const total = files.reduce((sum, file) => sum + file.size, 0);
  let completed = 0;
  for (const directory of directories) await fs.promises.mkdir(directory, { recursive: true });
  for (const file of files) {
    await fs.promises.mkdir(path.dirname(file.to), { recursive: true });
    await fs.promises.cp(file.from, file.to, { force: false, errorOnExist: true });
    completed += file.size;
    onProgress(total ? completed / total : 1);
  }
  if (!files.length) onProgress(1);
}

module.exports = copyWithProgress;
