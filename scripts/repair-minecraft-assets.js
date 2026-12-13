#!/usr/bin/env node

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');

const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const requestedRoots = process.argv.slice(2);
const roots = requestedRoots.length
  ? requestedRoots
  : [path.join(appData, '.minecraft'), path.join(appData, '.minecraft-launcher', 'minecraft-data')];

function sha1(filePath) {
  return crypto.createHash('sha1').update(fs.readFileSync(filePath)).digest('hex');
}

function download(url, destinationPath, expectedHash, expectedSize) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    const temporaryPath = `${destinationPath}.repair-${process.pid}-${Date.now()}`;
    const request = https.get(url, { timeout: 30000 }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`HTTP ${response.statusCode} for ${url}`));
        return;
      }
      const output = fs.createWriteStream(temporaryPath, { flags: 'wx' });
      response.pipe(output);
      output.on('finish', () => {
        output.close(() => {
          try {
            const stats = fs.statSync(temporaryPath);
            if (expectedSize > 0 && stats.size !== expectedSize) {
              throw new Error(`Size mismatch for ${expectedHash}`);
            }
            if (sha1(temporaryPath) !== expectedHash) {
              throw new Error(`SHA1 mismatch for ${expectedHash}`);
            }
            fs.renameSync(temporaryPath, destinationPath);
            resolve();
          } catch (error) {
            fs.rmSync(temporaryPath, { force: true });
            reject(error);
          }
        });
      });
      output.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error(`Timeout for ${url}`)));
    request.on('error', (error) => {
      fs.rmSync(temporaryPath, { force: true });
      reject(error);
    });
  });
}

async function repairRoot(root) {
  const indexesDir = path.join(root, 'assets', 'indexes');
  if (!fs.existsSync(indexesDir)) return { root, skipped: true, repaired: 0, checked: 0 };
  const indexFiles = fs.readdirSync(indexesDir).filter((name) => name.endsWith('.json'));
  const objects = new Map();
  for (const name of indexFiles) {
    const data = JSON.parse(fs.readFileSync(path.join(indexesDir, name), 'utf8'));
    for (const asset of Object.values(data.objects || {})) {
      const hash = String(asset?.hash || '');
      if (/^[a-f0-9]{40}$/i.test(hash)) objects.set(hash, Number(asset.size || 0));
    }
  }
  const pending = [...objects].filter(([hash, size]) => {
    const target = path.join(root, 'assets', 'objects', hash.slice(0, 2), hash);
    return !fs.existsSync(target) || (size > 0 && fs.statSync(target).size !== size);
  });
  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const [hash, size] = pending[cursor++];
      const target = path.join(root, 'assets', 'objects', hash.slice(0, 2), hash);
      await download(`https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`, target, hash, size);
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, Math.max(1, pending.length)) }, worker));
  return { root, checked: objects.size, repaired: pending.length, skipped: false };
}

(async () => {
  const results = [];
  for (const root of roots) results.push(await repairRoot(path.resolve(root)));
  process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
})().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
