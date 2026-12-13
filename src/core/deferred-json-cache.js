'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Disposable cache writes never block IPC or create state backups.
module.exports = function createDeferredJsonCache(file, { delay = 750 } = {}) {
  let timer, latest, writing = Promise.resolve();
  return value => {
    latest = value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const data = JSON.stringify(latest);
      writing = writing.catch(() => {}).then(async () => {
        const temporary = `${file}.${process.pid}.tmp`;
        try {
          await fs.promises.mkdir(path.dirname(file), { recursive: true });
          await fs.promises.writeFile(temporary, data);
          await fs.promises.rename(temporary, file);
        } catch {
          await fs.promises.unlink(temporary).catch(() => {});
        }
      });
    }, delay);
    timer.unref?.();
  };
};
