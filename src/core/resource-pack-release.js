'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

function createResourcePackRelease(directory) {
  const requestPath = path.join(directory, `.resource-pack-release-${randomUUID()}`);
  const readyPath = `${requestPath}.ready`;
  const resultPath = `${requestPath}.result`;
  const temporaryPath = `${requestPath}.tmp`;
  let queue = Promise.resolve();
  let closed = false;

  async function send(fileName) {
    if (closed || !fileName || /[\r\n/\\]/u.test(fileName) || fileName === '.' || fileName === '..') return false;
    if (!await fs.access(readyPath).then(() => true, () => false)) return false;
    const requestId = randomUUID();
    try {
      await fs.writeFile(temporaryPath, `${requestId}\n${fileName}`, 'utf8');
      await fs.rename(temporaryPath, requestPath);
      const deadline = Date.now() + 45000;
      while (!closed && Date.now() < deadline) {
        const result = await fs.readFile(resultPath, 'utf8').catch(() => '');
        const [completedId, status] = result.split('\n');
        if (completedId === requestId && status === 'ok') return true;
        if (completedId === requestId && status === 'error') throw new Error('Minecraft could not reload its resource packs.');
        await delay(150);
      }
      if (closed) return false;
      throw new Error('Minecraft did not finish reloading its resource packs. Try again once the reload is complete.');
    } finally {
      await Promise.allSettled([temporaryPath, requestPath, resultPath].map((file) => fs.unlink(file)));
    }
  }

  return {
    requestPath,
    release(fileName) {
      const result = queue.then(() => send(fileName));
      queue = result.catch(() => {});
      return result;
    },
    close() {
      closed = true;
      void Promise.allSettled([readyPath, resultPath, requestPath, temporaryPath].map((file) => fs.unlink(file)));
    }
  };
}

module.exports = { createResourcePackRelease };
